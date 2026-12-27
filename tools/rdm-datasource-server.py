#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
RDM 数据源服务 —— 给 RemoteDesktopManager 提供「可读 + 可写」的团队数据文件接口。

只做一件事：把服务器上的 JSON 文件通过 HTTP 暴露成数据源，支持多个团队用不同数据文件。

    GET  /DataSource.json   默认数据文件（--file），200 + JSON 内容（不存在时返回 404）
    GET  /teamA.json        团队数据文件，实际文件在 --dir 目录下的 teamA.json（不存在返回 404）
    PUT  /teamA.json        201/200 原子写入（先写临时文件再 rename，不会写坏；不存在会自动新建）
    HEAD /teamA.json        200/404，方便排查
    GET  /health            {"ok": true}

多团队：A 团队用 http://IP:8899/teamA.json?token=X，B 团队用 http://IP:8899/teamB.json?token=X，
       各自落到 --dir（默认 /opt/rdm/teams）下独立文件，读写互不影响。

启动（只需要 python3，无第三方依赖）：
    python3 rdm-datasource-server.py --port 8899 --file /www/wwwroot/rdm/DataSource.json

可选鉴权（token 一致即可，三种写法都支持）：
    http://IP:8899/DataSource.json?token=SECRET
    请求头 X-RDM-Token: SECRET
    http://IP:8899/SECRET/DataSource.json
"""

import argparse
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote
import re

WRITE_LOCK = threading.Lock()
CONF = {
    'file': os.path.abspath('DataSource.json'),
    'dir': '',            # 多团队数据文件目录（主进程里按 --file 所在目录 + teams 推导）
    'token': '',
    'name': 'DataSource.json',
}
FILE_NAME_RE = re.compile(r'^[A-Za-z0-9_\-\u4e00-\u9fa5][A-Za-z0-9_\-\u4e00-\u9fa5.]*\.json$', re.I)
MAX_BODY = 16 * 1024 * 1024  # 16MB，正常数据文件只有几十 KB


def log(msg):
    sys.stdout.write('[%s] %s\n' % (time.strftime('%Y-%m-%d %H:%M:%S'), msg))
    sys.stdout.flush()


class Handler(BaseHTTPRequestHandler):
    server_version = 'RDMDataSource/1.0'
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        log('%s %s' % (self.address_string(), fmt % args))

    # ---------- 内部工具 ----------

    def _send(self, status, body=b'', ctype='application/json; charset=utf-8', extra=None):
        self.send_response(status)
        if body:
            self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, PUT, HEAD, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-RDM-Token')
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        if body and self.command != 'HEAD':
            self.wfile.write(body)

    def _json_err(self, status, msg):
        body = json.dumps({'error': msg}, ensure_ascii=False).encode('utf-8')
        self._send(status, body)

    def _check_auth(self, segs, query):
        token = CONF['token']
        if not token:
            return True
        if (parse_qs(query).get('token') or [''])[0] == token:
            return True
        if self.headers.get('X-RDM-Token', '') == token:
            return True
        if segs and segs[0] == token:
            return True
        return False

    def _resolve_file(self, segs):
        """请求路径 → 数据文件绝对路径；非法路径返回 None。
        - / 或默认文件名(DataSource.json) → 默认 --file
        - /<team>.json → --dir/<team>.json（多团队隔离，自动校验防目录穿越）"""
        if CONF['token'] and segs and segs[0] == CONF['token']:
            segs = segs[1:]
        if not segs:
            return CONF['file']
        if len(segs) != 1:
            return None
        name = segs[0]
        if name.lower() == CONF['name'].lower():
            return CONF['file']
        if not FILE_NAME_RE.match(name) or '..' in name:
            return None
        base = os.path.abspath(CONF['dir'])
        target = os.path.abspath(os.path.join(base, name))
        if os.path.dirname(target) != base:
            return None
        return target

    # ---------- 各方法 ----------

    def do_OPTIONS(self):
        self._send(204)

    def do_HEAD(self):
        self._handle_read(head_only=True)

    def do_GET(self):
        self._handle_read(head_only=False)

    def _handle_read(self, head_only):
        parsed = urlparse(self.path)
        segs = [unquote(s) for s in parsed.path.split('/') if s]
        if 'health' in segs:  # 健康检查不需要 token，方便排查
            return self._send(200, b'{"ok": true}')
        if not self._check_auth(segs, parsed.query):
            return self._json_err(401, 'unauthorized')
        target = self._resolve_file(segs)
        if not target:
            return self._json_err(404, 'not found')

        with WRITE_LOCK:
            try:
                with open(target, 'rb') as fp:
                    body = fp.read()
                mtime = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(os.path.getmtime(target)))
            except FileNotFoundError:
                body = None
                mtime = ''
            except Exception as e:  # 权限等
                return self._json_err(500, 'read failed: %s' % e)

        if body is None:
            if head_only:
                self.send_response(404)
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            return self._json_err(404, 'data file not created yet')

        if head_only:
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            return

        log('  -> GET %s %d bytes, mtime=%s' % (os.path.basename(target), len(body), mtime))
        self._send(200, body)

    def do_PUT(self):
        parsed = urlparse(self.path)
        segs = [unquote(s) for s in parsed.path.split('/') if s]
        if not self._check_auth(segs, parsed.query):
            return self._json_err(401, 'unauthorized')
        target = self._resolve_file(segs)
        if not target:
            return self._json_err(404, 'not found')

        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            return self._json_err(400, 'bad Content-Length')
        if length <= 0:
            return self._json_err(400, 'empty body')
        if length > MAX_BODY:
            return self._json_err(413, 'body too large')

        raw = self.rfile.read(length)
        try:
            text = raw.decode('utf-8')
            data = json.loads(text)
        except Exception as e:
            log('  -> PUT 拒绝：body 不是合法 JSON（%s）' % e)
            return self._json_err(400, 'body is not valid JSON: %s' % e)

        count = len(data) if isinstance(data, list) else 'obj'
        path = target
        folder = os.path.dirname(path) or '.'
        try:
            os.makedirs(folder, exist_ok=True)
        except Exception as e:
            return self._json_err(500, 'mkdir failed: %s' % e)

        with WRITE_LOCK:
            existed = os.path.exists(path)
            tmp = '%s.tmp.%d.%d' % (path, os.getpid(), int(time.time() * 1000) % 100000)
            try:
                with open(tmp, 'wb') as fp:
                    fp.write(raw)
                    fp.flush()
                    os.fsync(fp.fileno())
                try:
                    os.chmod(tmp, 0o644)
                except Exception:
                    pass
                os.replace(tmp, path)
            except Exception as e:
                try:
                    os.unlink(tmp)
                except Exception:
                    pass
                log('  -> PUT 失败：%s' % e)
                return self._json_err(500, 'write failed: %s' % e)

        log('  -> PUT %s %d bytes, %s 条记录, %s' % (os.path.basename(path), len(raw), count, '覆盖' if existed else '新建'))
        self._send(201 if not existed else 200, json.dumps({
            'ok': True, 'bytes': len(raw), 'count': count,
            'created': not existed,
        }).encode('utf-8'))


def main():
    ap = argparse.ArgumentParser(description='RDM 数据源服务')
    ap.add_argument('--port', type=int, default=8899)
    ap.add_argument('--host', default='0.0.0.0')
    ap.add_argument('--file', default='DataSource.json', help='默认团队数据文件在服务器上的绝对路径')
    ap.add_argument('--dir', default='', help='多团队数据文件目录（默认：--file 所在目录/teams）')
    ap.add_argument('--token', default='', help='可选：访问令牌')
    args = ap.parse_args()

    CONF['file'] = os.path.abspath(args.file)
    CONF['token'] = (args.token or '').strip()
    CONF['name'] = os.path.basename(CONF['file'])
    CONF['dir'] = os.path.abspath(args.dir) if args.dir else os.path.join(os.path.dirname(CONF['file']) or '.', 'teams')
    folder = os.path.dirname(CONF['file']) or '.'
    try:
        os.makedirs(folder, exist_ok=True)
        os.makedirs(CONF['dir'], exist_ok=True)
    except Exception as e:
        log('创建目录失败: %s' % e)
        sys.exit(1)

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.daemon_threads = True
    log('RDM 数据源服务已启动')
    log('  监听:  http://%s:%d/' % ('0.0.0.0' if args.host == '0.0.0.0' else args.host, args.port))
    log('  默认文件: %s' % CONF['file'])
    log('  团队目录: %s（/<team>.json 各自独立存放）' % CONF['dir'])
    log('  鉴权:  %s' % ('token=' + CONF['token'] if CONF['token'] else '无（建议加 --token）'))
    log('  默认地址: http://<服务器IP>:%d/%s%s' % (args.port, CONF['name'], ('?token=' + CONF['token']) if CONF['token'] else ''))
    log('  团队地址: http://<服务器IP>:%d/<team>.json%s' % (args.port, ('?token=' + CONF['token']) if CONF['token'] else ''))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        log('收到 Ctrl+C，退出')
    finally:
        srv.server_close()


if __name__ == '__main__':
    main()
