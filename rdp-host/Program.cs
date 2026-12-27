using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Windows.Forms;
using AxMSTSCLib;
using MSTSCLib;

namespace RdpHost
{
    /// <summary>
    /// RDP ActiveX 宿主进程。
    ///
    /// 关键点（踩过的坑）：
    /// 1. 不同 Windows 的 mstscax.dll 支持的最高 MsTscAx CoClass 版本不同，
    ///    必须真正 Add 进窗体并创建句柄才能探测可用版本，高到低逐个试。
    /// 2. AxHost 包装类不实现 IMsTscAxEvents_Event（as 转换恒为 null），
    ///    事件必须用包装类自己声明的 .NET 事件（OnConnected/OnDisconnected/OnFatalError）。
    /// 3. 包装类属性返回的 AdvancedSettings 对象 RCW GetType() 是 System.__ComObject，
    ///    反射 GetProperty 全部拿不到 —— 必须强类型转换接口（IMsRdpClientAdvancedSettings/4/5/6）
    ///    才能设置密码 ClearTextPassword / CredSSP / SmartSizing 等，否则连接无法认证。
    /// 4. 宿主启动后不自动显示窗体，收到 connect 才按 rect 显示（避免 300x300 闪一下）。
    ///
    /// 通信协议（stdin 逐行 JSON 命令 / stdout 逐行 `RDPHOST:` JSON 事件）：
    ///   命令 connect / rect / activate / deactivate / close
    ///   事件 ready / connecting / connected / error{message} / disconnected{code}
    /// </summary>
    internal static class Program
    {
        private static HostForm _form;

        private static readonly string LogPath =
            Path.Combine(Path.GetTempPath(), "rdphost.log");

        internal static void Log(string msg)
        {
            try
            {
                File.AppendAllText(LogPath,
                    DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + " " + msg + Environment.NewLine);
            }
            catch { /* ignore */ }
        }

        [STAThread]
        private static void Main()
        {
            // 统一 UTF-8：Electron 侧 Node 写 stdin 是 UTF-8，默认控制台代码页（中文系统 GBK）会乱码
            try { Console.InputEncoding = new System.Text.UTF8Encoding(false); } catch { /* ignore */ }
            try { Console.OutputEncoding = new System.Text.UTF8Encoding(false); } catch { /* ignore */ }

            Log("=== RdpHost start ===");
            try
            {
                if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware();
            }
            catch (EntryPointNotFoundException)
            {
                try { SetProcessDPIAware(); } catch { /* ignore */ }
            }
            catch { /* ignore */ }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            _form = new HostForm();
            _form.HandleCreated += (s, e) => Emit("{\"event\":\"ready\"}");
            _form.FormClosed += (s, e) => Application.ExitThread();

            var reader = new Thread(() =>
            {
                string line;
                try
                {
                    while ((line = Console.In.ReadLine()) != null)
                    {
                        if (string.IsNullOrWhiteSpace(line)) continue;
                        var cmd = Json.Parse(line);
                        if (cmd == null) continue;
                        var form = _form;
                        if (form == null || form.IsDisposed) break;
                        try
                        {
                            var name = cmd.Get("cmd");
                            switch (name)
                            {
                                case "connect":
                                    form.BeginInvoke(new Action(() => form.Connect(cmd)));
                                    break;
                                case "rect":
                                    form.BeginInvoke(new Action(() => form.SetRect(cmd)));
                                    break;
                                case "activate":
                                    form.BeginInvoke(new Action(() => form.SetActive(true)));
                                    break;
                                case "deactivate":
                                    form.BeginInvoke(new Action(() => form.SetActive(false)));
                                    break;
                                case "close":
                                    form.BeginInvoke(new Action(() =>
                                    {
                                        try { form.Disconnect(); } catch { /* ignore */ }
                                        Application.ExitThread();
                                    }));
                                    break;
                            }
                        }
                        catch (Exception ex)
                        {
                            Log("cmd loop exception: " + ex.Message);
                            Emit("{\"event\":\"error\",\"message\":" + Json.Str(ex.Message) + "}");
                        }
                    }
                }
                catch (Exception ex)
                {
                    Log("stdin reader exception: " + ex.Message);
                }
                Log("stdin closed");
            });
            reader.IsBackground = true;
            reader.Start();

            // 不把 form 作为 Application.Run(form) 的入口（那样会立刻显示窗口）；
            // 用 ApplicationContext 保持消息循环，句柄手动创建（触发 ready）。
            var ctx = new ApplicationContext(_form);
            // ReSharper disable once UnusedVariable
            var unusedHandle = _form.Handle; // 强制创建句柄 → HandleCreated → ready
            Application.Run(ctx);
            Log("=== RdpHost exit ===");
        }

        /// <summary>stdout 输出事件，带前缀便于 Electron 过滤噪声。</summary>
        internal static void Emit(string json)
        {
            try
            {
                Console.Out.WriteLine("RDPHOST:" + json);
                Console.Out.Flush();
            }
            catch { /* ignore */ }
        }

        // DPI 感知：宿主按物理像素定位/定尺寸，与 Electron 传下来的 rect（CSS*scaleFactor）一致
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();
    }

    internal class HostForm : Form
    {
        private AxHost _rdp;              // 控件基类（具体版本运行时决定）
        private int _rdpVersion;          // 实际用到的 MsTscAx 版本
        private IntPtr _owner = IntPtr.Zero;
        private bool _closing;
        private bool _connected;
        private int _curX, _curY, _curW, _curH;
        private int _appliedW, _appliedH;     // 已经同步给远端的桌面分辨率
        private int _retryCount;
        private System.Windows.Forms.Timer _resizeTimer;
        private System.Windows.Forms.Timer _retryTimer;
        // 改分辨率瞬间 RDP 控件会清成黑屏 ~150-450ms：用一张旧画面快照盖住，等新帧出来再揭开
        private PictureBox _cover;
        private System.Drawing.Bitmap _coverBmp;
        private System.Windows.Forms.Timer _coverTimer;
        private int _coverStart;

        public HostForm()
        {
            AutoScaleMode = AutoScaleMode.None;   // 尺寸完全由 SetWindowPos 物理像素控制，禁止 WinForms 按 DPI 自动缩放
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            // 启动时放在屏幕外 1x1：窗体句柄创建时默认可见，但不闪窗；
            // 收到 connect 后再 SetWindowPos 挪到目标 rect。
            Location = new System.Drawing.Point(-32000, -32000);
            Size = new System.Drawing.Size(1, 1);
            Text = "RdpHost";
            BackColor = System.Drawing.Color.Black;

            // 窗口尺寸变化后（最大化/拖动边框/切标签）防抖同步远端桌面分辨率，
            // 让远端画面与控件像素 1:1，避免 SmartSizing 因宽高比不一致留黑边
            _resizeTimer = new System.Windows.Forms.Timer { Interval = 220 };
            _resizeTimer.Tick += (s, e) =>
            {
                _resizeTimer.Stop();
                SyncSessionSize();
            };
            _retryTimer = new System.Windows.Forms.Timer { Interval = 700 };
            _retryTimer.Tick += (s, e) =>
            {
                _retryTimer.Stop();
                if (_connected && !_closing) SyncSessionSize();
            };

            _cover = new PictureBox
            {
                Dock = DockStyle.Fill,
                SizeMode = PictureBoxSizeMode.StretchImage,
                BackColor = System.Drawing.Color.Black,
                TabStop = false,
                Visible = false
            };
            Controls.Add(_cover);

            _coverTimer = new System.Windows.Forms.Timer { Interval = 30 };
            _coverTimer.Tick += (s, e) => CoverTick();
        }

        /// <summary>建立 RDP 连接。</summary>
        internal void Connect(Json cmd)
        {
            try
            {
                var server = cmd.Get("server");
                var port = cmd.GetInt("port", 3389);
                var user = cmd.Get("user");
                var password = cmd.Get("password");
                var domain = cmd.Get("domain");
                _owner = new IntPtr(cmd.GetLong("hwnd", 0));

                _curX = cmd.GetInt("x", 0);
                _curY = cmd.GetInt("y", 0);
                _curW = cmd.GetInt("w", 1280);
                _curH = cmd.GetInt("h", 720);

                Program.Log("connect server=" + server + ":" + port + " user=" + user +
                            " domain=" + domain + " hwnd=" + _owner +
                            " rect=" + _curX + "," + _curY + "," + _curW + "x" + _curH);

                if (string.IsNullOrEmpty(server))
                {
                    Fail("server is empty");
                    return;
                }

                // 1) 从高到低探测可用的 ActiveX 控件版本
                if (!TryAttachRdpControl())
                {
                    Fail("未找到可用的 RDP ActiveX 控件（mstscax.dll 版本不受支持）");
                    return;
                }
                Program.Log("control attached version=" + _rdpVersion);

                // 2) 基础属性（包装类直接暴露的强类型属性，反射设置没问题）
                SetProp(_rdp, "Server", server);
                SetProp(_rdp, "UserName", user);
                if (!string.IsNullOrEmpty(domain)) SetProp(_rdp, "Domain", domain);
                SetProp(_rdp, "ColorDepth", 32);
                _appliedW = Math.Max(200, Math.Min(8192, _curW));
                _appliedH = Math.Max(200, Math.Min(8192, _curH));
                SetProp(_rdp, "DesktopWidth", _appliedW);
                SetProp(_rdp, "DesktopHeight", _appliedH);

                // 3) 高级属性（强类型接口转换，反射对 __ComObject 无效！）
                ApplyAdvancedSettings(port, password);

                // 4) 事件（包装类的 .NET 事件，非 COM 事件接口）
                SubscribeEvents();
                Program.Log("events subscribed");

                // 5) owner 停靠 + 定位 + 显示 + 连接
                SetOwner(_owner);
                Program.Log("owner set");
                ApplyRect();
                Program.Log("rect applied visible=" + Visible);
                SetActive(true);
                Program.Log("activated visible=" + Visible + " native=" + IsWindowVisible(Handle));
                if (InvokeConnect())
                    Program.Emit("{\"event\":\"connecting\",\"version\":" + _rdpVersion + "}");
            }
            catch (Exception ex)
            {
                Program.Log("connect exception: " + ex);
                Fail(ex.Message);
            }
        }

        /// <summary>调用控件的 Connect()，失败时上报 error 并返回 false。</summary>
        private bool InvokeConnect()
        {
            var m = _rdp.GetType().GetMethod("Connect", Type.EmptyTypes);
            if (m == null)
            {
                Fail("RDP 控件不支持 Connect 方法");
                return false;
            }
            try
            {
                m.Invoke(_rdp, null);
                Program.Log("Connect() invoked");
                return true;
            }
            catch (Exception ex)
            {
                var inner = ex is System.Reflection.TargetInvocationException && ex.InnerException != null
                    ? ex.InnerException : ex;
                Program.Log("Connect() failed: " + inner.Message);
                Fail("Connect 失败: " + inner.Message);
                return false;
            }
        }

        private void Fail(string message)
        {
            Program.Log("FAIL: " + message);
            Program.Emit("{\"event\":\"error\",\"message\":" + Json.Str(message) + "}");
        }

        // ---------- 事件（必须用包装类声明的 .NET 事件） ----------

        private void SubscribeEvents()
        {
            var t = typeof(HostForm);
            var flags = System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance;

            try
            {
                var evConn = _rdp.GetType().GetEvent("OnConnected");
                if (evConn != null)
                    evConn.AddEventHandler(_rdp, new EventHandler(Rdp_OnConnected));
                else
                    Program.Log("no OnConnected event");
            }
            catch (Exception ex) { Program.Log("sub OnConnected fail: " + ex.Message); }

            try
            {
                var evDisc = _rdp.GetType().GetEvent("OnDisconnected");
                if (evDisc != null)
                {
                    var m = t.GetMethod("Rdp_OnDisconnected", flags);
                    var del = Delegate.CreateDelegate(evDisc.EventHandlerType, this, m);
                    evDisc.AddEventHandler(_rdp, del);
                }
                else
                    Program.Log("no OnDisconnected event");
            }
            catch (Exception ex) { Program.Log("sub OnDisconnected fail: " + ex.Message); }

            try
            {
                var evFatal = _rdp.GetType().GetEvent("OnFatalError");
                if (evFatal != null)
                {
                    var m = t.GetMethod("Rdp_OnFatalError", flags);
                    var del = Delegate.CreateDelegate(evFatal.EventHandlerType, this, m);
                    evFatal.AddEventHandler(_rdp, del);
                }
            }
            catch (Exception ex) { Program.Log("sub OnFatalError fail: " + ex.Message); }
        }

        private void Rdp_OnConnected(object sender, EventArgs e)
        {
            Program.Log("event connected, ctrl=" + SafeCtrlSize());
            _connected = true;
            Program.Emit("{\"event\":\"connected\"}");
            // 连上后再对齐一次：连接过程中控件/窗口可能发生过尺寸微调
            ScheduleSizeSync();
        }

        private void Rdp_OnDisconnected(object sender, AxMSTSCLib.IMsTscAxEvents_OnDisconnectedEvent e)
        {
            var reason = 0;
            try { reason = e.discReason; } catch { /* ignore */ }
            _connected = false;
            try { _resizeTimer.Stop(); _retryTimer.Stop(); } catch { /* ignore */ }
            HideCover();
            Program.Log("event disconnected reason=" + reason);
            Program.Emit("{\"event\":\"disconnected\",\"code\":" + reason + "}");
            if (!_closing)
            {
                _closing = true;
                try { BeginInvoke(new Action(() => Application.ExitThread())); } catch { /* ignore */ }
            }
        }

        private void Rdp_OnFatalError(object sender, AxMSTSCLib.IMsTscAxEvents_OnFatalErrorEvent e)
        {
            var code = 0;
            try { code = e.errorCode; } catch { /* ignore */ }
            Program.Log("event fatal error code=" + code);
            Program.Emit("{\"event\":\"error\",\"message\":" +
                         Json.Str("远程桌面连接错误 (代码 " + code + ")") + "}");
        }

        // ---------- 属性设置 ----------

        /// <summary>
        /// 高级属性：必须强类型转换为接口（RCW GetType() 是 System.__ComObject，
        /// 反射 GetProperty 永远不会命中）。按属性所属接口分层设置，旧系统自动降级。
        /// </summary>
        private void ApplyAdvancedSettings(int port, string password)
        {
            object advObj = null;
            for (int v = 9; v >= 0 && advObj == null; v--)
            {
                var name = v == 0 ? "AdvancedSettings" : "AdvancedSettings" + v;
                try
                {
                    var p = _rdp.GetType().GetProperty(name);
                    if (p != null) advObj = p.GetValue(_rdp, null);
                }
                catch { /* 该版本无此属性 */ }
            }
            if (advObj == null)
            {
                Program.Log("no AdvancedSettings property available");
                return;
            }

            // 基础接口：所有版本都有 —— 自动登录密码 / SmartSizing / 端口 / 重定向
            var adv = advObj as IMsRdpClientAdvancedSettings;
            if (adv != null)
            {
                try { adv.SmartSizing = true; } catch (Exception ex) { Program.Log("SmartSizing: " + ex.Message); }
                try
                {
                    if (!string.IsNullOrEmpty(password))
                        adv.ClearTextPassword = password;
                }
                catch (Exception ex) { Program.Log("ClearTextPassword: " + ex.Message); }
                try { adv.RedirectDrives = false; } catch { /* ignore */ }
                try { adv.RedirectPrinters = false; } catch { /* ignore */ }
                try { adv.RedirectSmartCards = false; } catch { /* ignore */ }
                try { if (port > 0 && port != 3389) adv.RDPPort = port; } catch { /* ignore */ }
                Program.Log("base advanced settings applied");
            }

            // AuthenticationLevel：IMsRdpClientAdvancedSettings4+
            var a4 = advObj as IMsRdpClientAdvancedSettings4;
            if (a4 != null)
            {
                try { a4.AuthenticationLevel = 2; } catch (Exception ex) { Program.Log("AuthenticationLevel: " + ex.Message); }
            }

            // RedirectClipboard：IMsRdpClientAdvancedSettings5+
            var a5 = advObj as IMsRdpClientAdvancedSettings5;
            if (a5 != null)
            {
                try { a5.RedirectClipboard = true; } catch { /* ignore */ }
            }

            // EnableCredSspSupport：IMsRdpClientAdvancedSettings6+
            var a6 = advObj as IMsRdpClientAdvancedSettings6;
            if (a6 != null)
            {
                try { a6.EnableCredSspSupport = true; } catch (Exception ex) { Program.Log("EnableCredSspSupport: " + ex.Message); }
            }
        }

        internal void SetRect(Json cmd)
        {
            _curX = cmd.GetInt("x", _curX);
            _curY = cmd.GetInt("y", _curY);
            _curW = cmd.GetInt("w", _curW);
            _curH = cmd.GetInt("h", _curH);
            ApplyRect();
            ScheduleSizeSync();
        }

        private string SafeCtrlSize()
        {
            try { return _rdp != null && !_rdp.IsDisposed ? _rdp.Width + "x" + _rdp.Height : "n/a"; }
            catch { return "err"; }
        }

        private void ScheduleSizeSync()
        {
            if (!_connected || _rdp == null || _rdp.IsDisposed) return;
            _retryCount = 0;
            try { _retryTimer.Stop(); _resizeTimer.Stop(); _resizeTimer.Start(); } catch { /* ignore */ }
        }

        /// <summary>抓取当前控件画面平铺到覆盖层；返回是否成功显示覆盖层。</summary>
        private bool ShowCover()
        {
            try
            {
                if (_cover.Visible) return true;
                if (_coverBmp != null) { try { _coverBmp.Dispose(); } catch { /* ignore */ } _coverBmp = null; }
                int w = Math.Max(1, ClientSize.Width), h = Math.Max(1, ClientSize.Height);
                var bmp = new System.Drawing.Bitmap(w, h);
                using (var g = System.Drawing.Graphics.FromImage(bmp))
                    g.CopyFromScreen(PointToScreen(System.Drawing.Point.Empty), System.Drawing.Point.Empty, new System.Drawing.Size(w, h));
                _coverBmp = bmp;
                _cover.Image = bmp;
                _cover.Visible = true;
                _cover.BringToFront();
                _cover.Update();
                return true;
            }
            catch (Exception ex)
            {
                Program.Log("ShowCover fail: " + ex.Message);
                return false;
            }
        }

        private void StartCoverWait()
        {
            _coverStart = Environment.TickCount;
            try { _coverTimer.Stop(); _coverTimer.Start(); } catch { /* ignore */ }
        }

        private void CoverTick()
        {
            try
            {
                int elapsed = unchecked(Environment.TickCount - _coverStart);
                // 实测 Update 返回后 ~110-130ms 控件才被清成黑屏，~400ms 新帧到达。
                // 所以前 400ms 无论读到什么都继续盖着；之后读到有内容说明新帧已到，再揭开。
                if (elapsed >= 400 && (ControlHasContent() || elapsed >= 2500))
                {
                    _coverTimer.Stop();
                    HideCover();
                    Program.Log("cover lifted after " + elapsed + "ms");
                }
            }
            catch { /* ignore */ }
        }

        /// <summary>用 PrintWindow 直接读 RDP 控件位图：黑屏期间全黑，新帧到达后有内容。</summary>
        private bool ControlHasContent()
        {
            try
            {
                if (_rdp == null || _rdp.IsDisposed) return false;
                int w = _rdp.Width, h = _rdp.Height;
                if (w < 8 || h < 8) return false;
                using (var bmp = new System.Drawing.Bitmap(w, h))
                {
                    using (var g = System.Drawing.Graphics.FromImage(bmp))
                    {
                        IntPtr hdc = g.GetHdc();
                        bool ok;
                        try { ok = PrintWindow(_rdp.Handle, hdc, 2); }
                        finally { g.ReleaseHdc(hdc); }
                        if (!ok) return false;
                    }
                    int stepX = Math.Max(1, w / 40), stepY = Math.Max(1, h / 40);
                    for (int y = 0; y < h; y += stepY)
                    {
                        for (int x = 0; x < w; x += stepX)
                        {
                            var c = bmp.GetPixel(x, y);
                            if (c.R + c.G + c.B > 24) return true;
                        }
                    }
                    return false;
                }
            }
            catch { return false; }
        }

        private void HideCover()
        {
            try
            {
                _coverTimer.Stop();
                _cover.Visible = false;
                _cover.Image = null;
            }
            catch { /* ignore */ }
        }

        /// <summary>
        /// 把远端桌面分辨率同步为控件当前像素尺寸。
        /// SmartSizing 在宽高比不一致时会等比缩放并留黑边；只要会话分辨率 == 控件尺寸，
        /// 画面就 1:1 铺满，无黑边也不模糊。
        /// 用 IMsRdpClient9.UpdateSessionDisplaySettings（RDP 8.1+，会话内动态改分辨率不闪断）。
        /// 实测：刚 connected 时远端还没完成登录，调用会返回 E_UNEXPECTED；需等 2~4 秒后重试。
        /// </summary>
        private void SyncSessionSize()
        {
            if (!_connected || _rdp == null || _rdp.IsDisposed) return;
            int w, h;
            try
            {
                w = _rdp.Width;
                h = _rdp.Height;
            }
            catch { return; }
            w = Math.Max(200, Math.Min(8192, w));
            h = Math.Max(200, Math.Min(8192, h));
            if (w == _appliedW && h == _appliedH) return;

            object ocx = null;
            try { ocx = _rdp.GetOcx(); } catch (Exception ex) { Program.Log("GetOcx fail: " + ex.Message); }

            var c9 = ocx as IMsRdpClient9;
            if (c9 != null)
            {
                bool covered = ShowCover();
                try
                {
                    c9.UpdateSessionDisplaySettings((uint)w, (uint)h, (uint)w, (uint)h, 0, 100, 100);
                    _appliedW = w;
                    _appliedH = h;
                    _retryCount = 0;
                    Program.Log("UpdateSessionDisplaySettings " + w + "x" + h + " ok covered=" + covered);
                    if (covered) StartCoverWait();
                    else HideCover();
                    return;
                }
                catch (Exception ex)
                {
                    HideCover();
                    if (_retryCount % 5 == 0)
                        Program.Log("UpdateSessionDisplaySettings " + w + "x" + h + " fail(" + _retryCount + "): " + ex.Message);
                }
            }

            // 还没登录完成 / 远端暂不支持：稍后自动重试（用户此后再次拖动会重新触发）
            if (_retryCount < 24)
            {
                _retryCount++;
                try { _retryTimer.Stop(); _retryTimer.Start(); } catch { /* ignore */ }
            }
            else
            {
                Program.Log("SyncSessionSize give up version=" + _rdpVersion + " want=" + w + "x" + h);
            }
        }

        internal void SetActive(bool active)
        {
            if (IsDisposed) return;
            try
            {
                // 只用原生 ShowWindow：不调用 WinForms Show()/Hide()，
                // 避免切换标签时触发 WinForms 与 owner 窗口的同步消息阻塞
                if (!active) HideCover();
                ShowWindow(Handle, active ? SW_SHOWNOACTIVATE : SW_HIDE);
            }
            catch { /* ignore */ }
        }

        internal void Disconnect()
        {
            _closing = true;
            try
            {
                var m = _rdp?.GetType().GetMethod("Disconnect", Type.EmptyTypes);
                if (m != null) m.Invoke(_rdp, null);
            }
            catch { /* ignore */ }
        }

        private void ApplyRect()
        {
            if (IsDisposed) return;
            int x = _curX, y = _curY, w = Math.Max(1, _curW), h = Math.Max(1, _curH);
            if (_owner != IntPtr.Zero)
            {
                var pt = new POINT { X = x, Y = y };
                if (ClientToScreen(_owner, ref pt)) { x = pt.X; y = pt.Y; }
            }
            if (!Visible)
            {
                // 未显示前用 Bounds 定位：同步 WinForms 内部位置/尺寸，
                // 否则 Show() 会按默认 Size(300x300) 重新摆放
                StartPosition = FormStartPosition.Manual;
                SetBounds(x, y, w, h);
            }
            else
            {
                SetWindowPos(Handle, IntPtr.Zero, x, y, w, h,
                    SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
            }
        }

        private void SetOwner(IntPtr owner)
        {
            if (owner == IntPtr.Zero) return;
            try
            {
                if (IntPtr.Size == 8) SetWindowLongPtr(Handle, GWLP_HWNDPARENT, owner);
                else SetWindowLong(Handle, GWLP_HWNDPARENT, owner.ToInt32());
                var ex = GetWindowLong(Handle, GWL_EXSTYLE);
                SetWindowLong(Handle, GWL_EXSTYLE, ex | WS_EX_TOOLWINDOW);
            }
            catch { /* ignore */ }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            _closing = true;
            base.OnFormClosing(e);
        }

        // ---------- 反射工具：探测并挂载控件 ----------
        /// <summary>
        /// 从高到低尝试创建 RDP ActiveX 控件：必须真正 Add 进窗体并创建句柄，
        /// 才能触发 CoClass 实例化（部分系统 mstscax.dll 不支持高版本 CoClass，
        /// 会在这一步抛 CLASS_E_CLASSNOTAVAILABLE）。成功即留在 _rdp / _rdpVersion。
        /// </summary>
        private bool TryAttachRdpControl()
        {
            var asm = typeof(AxMsRdpClient2NotSafeForScripting).Assembly;
            for (int v = 12; v >= 2; v--)
            {
                var tn = "AxMSTSCLib.AxMsRdpClient" + v + "NotSafeForScripting";
                var t = asm.GetType(tn);
                if (t == null) continue;
                AxHost ctrl = null;
                try
                {
                    ctrl = Activator.CreateInstance(t) as AxHost;
                    if (ctrl == null) continue;
                    ((System.ComponentModel.ISupportInitialize)ctrl).BeginInit();
                    SuspendLayout();
                    ctrl.Dock = DockStyle.Fill;
                    ctrl.Enabled = true;
                    Controls.Add(ctrl);
                    ((System.ComponentModel.ISupportInitialize)ctrl).EndInit();
                    // 强制创建控件句柄 → 真正 CoCreate MsTscAx，不支持会在此抛异常
                    var probe = ctrl.Handle;
                    ResumeLayout(false);
                    _rdp = ctrl;
                    _rdpVersion = v;
                    return true;
                }
                catch
                {
                    try
                    {
                        if (ctrl != null)
                        {
                            try { Controls.Remove(ctrl); } catch { /* ignore */ }
                            try { ctrl.Dispose(); } catch { /* ignore */ }
                        }
                    }
                    catch { /* ignore */ }
                    ResumeLayout(false);
                }
            }
            return false;
        }

        private static bool SetProp(object obj, string name, object val)
        {
            try
            {
                var p = obj.GetType().GetProperty(name);
                if (p == null || !p.CanWrite) return false;
                if (val != null && p.PropertyType != val.GetType())
                    val = Convert.ChangeType(val, p.PropertyType);
                p.SetValue(obj, val, null);
                return true;
            }
            catch { return false; }
        }

        // ---------- Win32 ----------
        private const uint SWP_NOZORDER = 0x0004;
        private const uint SWP_NOACTIVATE = 0x0010;
        private const uint SWP_FRAMECHANGED = 0x0020;
        private const int SW_HIDE = 0;
        private const int SW_SHOWNOACTIVATE = 4;
        private const int GWLP_HWNDPARENT = -8;
        private const int GWL_EXSTYLE = -20;
        private const int WS_EX_TOOLWINDOW = 0x00000080;

        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
        private struct POINT { public int X; public int Y; }

        [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
        private static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [System.Runtime.InteropServices.DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW", SetLastError = true)]
        private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);

        [System.Runtime.InteropServices.DllImport("user32.dll", EntryPoint = "SetWindowLongW", SetLastError = true)]
        private static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);

        [System.Runtime.InteropServices.DllImport("user32.dll", EntryPoint = "GetWindowLongW", SetLastError = true)]
        private static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    }

    /// <summary>极简 JSON 解析：只支持本协议用到的 string/number/bool 扁平对象。</summary>
    internal class Json
    {
        private readonly Dictionary<string, object> _map = new Dictionary<string, object>();

        public static Json Parse(string line)
        {
            var j = new Json();
            int i = 0;
            try
            {
                void SkipWs() { while (i < line.Length && char.IsWhiteSpace(line[i])) i++; }
                SkipWs();
                if (i >= line.Length || line[i] != '{') return null;
                i++;
                while (i < line.Length)
                {
                    SkipWs();
                    if (i >= line.Length || line[i] == '}') break;
                    if (line[i] == ',') { i++; continue; }
                    if (line[i] != '"') break;
                    var key = ReadString();
                    SkipWs();
                    if (i >= line.Length || line[i] != ':') break;
                    i++;
                    SkipWs();
                    object val;
                    if (i < line.Length && line[i] == '"') val = ReadString();
                    else
                    {
                        int start = i;
                        while (i < line.Length && line[i] != ',' && line[i] != '}' && !char.IsWhiteSpace(line[i])) i++;
                        var token = line.Substring(start, i - start);
                        if (token == "true") val = true;
                        else if (token == "false") val = false;
                        else if (double.TryParse(token, System.Globalization.NumberStyles.Any,
                                     System.Globalization.CultureInfo.InvariantCulture, out var d)) val = d;
                        else val = token;
                    }
                    j._map[key] = val;
                }
                return j;
            }
            catch { return null; }

            string ReadString()
            {
                i++; // skip opening quote
                var sb = new System.Text.StringBuilder();
                while (i < line.Length)
                {
                    var c = line[i++];
                    if (c == '"') break;
                    if (c == '\\' && i < line.Length)
                    {
                        var n = line[i++];
                        switch (n)
                        {
                            case 'n': sb.Append('\n'); break;
                            case 'r': sb.Append('\r'); break;
                            case 't': sb.Append('\t'); break;
                            case '"': sb.Append('"'); break;
                            case '\\': sb.Append('\\'); break;
                            case 'u':
                                if (i + 4 <= line.Length)
                                {
                                    var hex = line.Substring(i, 4);
                                    i += 4;
                                    if (int.TryParse(hex, System.Globalization.NumberStyles.HexNumber, null, out var cp))
                                        sb.Append((char)cp);
                                }
                                break;
                            default: sb.Append(n); break;
                        }
                    }
                    else sb.Append(c);
                }
                return sb.ToString();
            }
        }

        public string Get(string key) => _map.TryGetValue(key, out var v) && v != null ? v.ToString() : "";
        public int GetInt(string key, int def)
        {
            if (_map.TryGetValue(key, out var v) && v is double d) return (int)Math.Round(d);
            return def;
        }
        public long GetLong(string key, long def)
        {
            if (_map.TryGetValue(key, out var v) && v is double d) return (long)d;
            return def;
        }
        public static string Str(string s)
        {
            if (s == null) return "\"\"";
            return "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"")
                       .Replace("\n", "\\n").Replace("\r", "\\r") + "\"";
        }
    }
}
