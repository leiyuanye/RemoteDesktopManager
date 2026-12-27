/**
 * 登录页（全屏覆盖）
 * - 管理员账号：全部权限
 * - 子账号（只读）：只能查看和连接服务器
 * 首次使用（尚未创建账号文件）时，登录页提示默认管理员账号 admin / admin123
 */

import React, { useState } from 'react'
import { Button, Input } from 'antd'
import { UserOutlined, LockOutlined, LoginOutlined } from '@ant-design/icons'
import TitleBar from './TitleBar'
import type { AuthUser } from '../types'

interface Props {
  /** 是否尚未创建任何账号（首次使用） */
  needsBootstrap?: boolean
  onSuccess: (user: AuthUser) => void
}

const LoginScreen: React.FC<Props> = ({ needsBootstrap, onSuccess }) => {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleLogin = async () => {
    if (submitting) return
    const name = username.trim()
    if (!name || !password) {
      setError('请输入账号和密码')
      return
    }
    if (!window.rdm?.auth) {
      setError('登录服务不可用')
      return
    }
    setSubmitting(true)
    setError('')
    try {
      const r = await window.rdm.auth.login(name, password)
      if (r.success && r.user) {
        onSuccess(r.user)
      } else {
        setError(r.error || '登录失败，请重试')
      }
    } catch (e) {
      setError((e as Error).message || '登录失败，请重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="login-screen">
      {window.rdm && <TitleBar />}
      <div className="login-body">
        <div className="login-card">
          <div className="login-logo" aria-hidden="true">
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none">
              <rect x="2" y="3" width="20" height="13" rx="2.2" stroke="currentColor" strokeWidth="1.7" />
              <path d="M8 20h8M12 16v4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              <path d="M6 7.5h7M6 10.5h4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.6" />
              <circle cx="17.5" cy="9" r="2.4" fill="currentColor" opacity="0.85" />
              <path d="M16.5 9l.8.8 1.4-1.5" stroke="#fff" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <h1 className="login-title">Windows运维远程桌面管理工具</h1>
          <p className="login-sub">请登录后使用 · 管理员可编辑连接，子账号仅可查看与连接</p>

          <div className="login-field">
            <Input
              size="large"
              prefix={<UserOutlined />}
              placeholder="账号"
              value={username}
              onChange={(e) => { setUsername(e.target.value); if (error) setError('') }}
              onPressEnter={handleLogin}
              autoFocus
              allowClear
            />
          </div>
          <div className="login-field">
            <Input.Password
              size="large"
              prefix={<LockOutlined />}
              placeholder="密码"
              value={password}
              onChange={(e) => { setPassword(e.target.value); if (error) setError('') }}
              onPressEnter={handleLogin}
            />
          </div>

          {error && <div className="login-error">{error}</div>}

          <Button
            type="primary"
            size="large"
            block
            icon={<LoginOutlined />}
            loading={submitting}
            onClick={handleLogin}
            className="login-submit"
          >
            登 录
          </Button>

          {needsBootstrap && (
            <div className="login-hint">
              <b>首次使用</b>：默认管理员账号 <code>admin</code>，初始密码 <code>admin123</code>。
              登录后请在「系统设置 → 账号权限」中修改管理员密码，并创建只读子账号给运营同事使用。
            </div>
          )}
          <div className="login-foot">账号与权限由管理员统一维护，团队各电脑自动同步</div>
        </div>
      </div>
    </div>
  )
}

export default LoginScreen
