/**
 * 连接表单 - 添加/编辑远程桌面连接
 */

import React, { useEffect, useState } from 'react'
import { Modal, Form, Input, InputNumber, Segmented, AutoComplete, Select, Tag } from 'antd'
import {
  UserOutlined,
  LockOutlined,
  GlobalOutlined,
  DesktopOutlined,
  NumberOutlined,
  FolderOutlined,
  InfoCircleOutlined,
  CloudServerOutlined,
} from '@ant-design/icons'
import type { ConnectionDisplay, CreateConnectionInput, ServerType } from '../types'
import { CLOUD_REGION_OPTIONS, DEFAULT_CLOUD_REGION } from '../utils/cloudRegions'

interface Props {
  visible: boolean
  editingConnection: ConnectionDisplay | null
  groups: string[]
  onSave: (v: CreateConnectionInput & { id?: string }) => void
  onCancel: () => void
}

const DEFAULT_USERNAME = 'Administrator'

const ConnectionForm: React.FC<Props> = ({ visible, editingConnection, groups, onSave, onCancel }) => {
  const [form] = Form.useForm()
  const [serverType, setServerType] = useState<ServerType>('windows')
  const isEdit = editingConnection !== null

  useEffect(() => {
    if (visible) {
      if (editingConnection) {
        form.setFieldsValue({
          clientName: editingConnection.clientName,
          group: editingConnection.group || '',
          serverType: editingConnection.serverType || 'windows',
          ipAddress: editingConnection.ipAddress,
          port: editingConnection.port,
          username: editingConnection.username,
          password: '',
          cloudInstanceId: editingConnection.cloudInstanceId || '',
          cloudRegion: editingConnection.cloudRegion || DEFAULT_CLOUD_REGION,
          cloudSecretId: editingConnection.cloudSecretId || '',
          cloudSecretKey: ''
        })
        setServerType(editingConnection.serverType || 'windows')
      } else {
        form.resetFields()
        form.setFieldsValue({
          serverType: 'windows',
          port: 3389,
          username: DEFAULT_USERNAME,
          group: '',
          cloudInstanceId: '',
          cloudRegion: DEFAULT_CLOUD_REGION,
          cloudSecretId: '',
          cloudSecretKey: ''
        })
        setServerType('windows')
      }
    }
  }, [visible, editingConnection])

  const keyAlreadySaved = !!editingConnection?.hasCloudSecretKey
  const originalCloudSecretId = (editingConnection?.cloudSecretId || '').trim()

  const handleOk = async () => {
    const v = await form.validateFields()
    const cloudInstanceId = (v.cloudInstanceId || '').trim()
    const cloudSecretId = cloudInstanceId ? (v.cloudSecretId || '').trim() : ''
    onSave({
      clientName: v.clientName,
      group: (v.group || '').trim(),
      serverType: 'windows',
      ipAddress: v.ipAddress,
      port: v.port ?? 3389,
      username: (v.username || '').trim() || DEFAULT_USERNAME,
      password: v.password || '',
      // 已移除堡垒机/VPN 选择，编辑时保留历史数据原值，新建为空
      bastionHosts: editingConnection?.bastionHosts ?? [],
      cloudInstanceId,
      cloudRegion: cloudInstanceId ? (v.cloudRegion || DEFAULT_CLOUD_REGION) : '',
      cloudSecretId,
      cloudSecretKey: cloudInstanceId && cloudSecretId ? (v.cloudSecretKey || '').trim() : '',
      ...(isEdit && editingConnection ? { id: editingConnection.id } : {})
    })
  }

  return (
    <Modal
      title={isEdit ? '编辑连接' : '新建连接'}
      open={visible}
      onOk={handleOk}
      onCancel={onCancel}
      okText="保存"
      cancelText="取消"
      width={420}
      destroyOnClose
      maskClosable={false}
      className="modal-modern conn-form-modal"
      okButtonProps={{ className: 'btn-primary' }}
      cancelButtonProps={{ style: { borderRadius: 6 } }}
    >
      <Form
        form={form}
        layout="vertical"
        autoComplete="off"
        size="middle"
        className="form-modern"
      >
        <div className="form-section">
          <div className="form-section-title">
            <InfoCircleOutlined />
            基本信息
          </div>

          <Form.Item
            name="clientName"
            label="连接名称"
            rules={[{ required: true, message: '请输入连接名称' }, { max: 60 }]}
          >
            <Input
              placeholder="如：公司服务器、数据库主机"
              prefix={<DesktopOutlined style={{ color: '#9ca3af' }} />}
              maxLength={60}
              allowClear
            />
          </Form.Item>

          <Form.Item name="group" label="分组">
            <AutoComplete
              options={groups.map((g) => ({ value: g }))}
              filterOption={(input, option) =>
                String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())
              }
            >
              <Input
                placeholder="选择已有分组，或直接输入新分组名称"
                prefix={<FolderOutlined style={{ color: '#9ca3af' }} />}
                maxLength={30}
                allowClear
              />
            </AutoComplete>
          </Form.Item>

          <div className="form-row">
            <Form.Item
              name="ipAddress"
              label="IP 地址"
              rules={[
                { required: true, message: '请输入 IP 地址' },
                { pattern: /^(\d{1,3}\.){3}\d{1,3}$/, message: '请输入有效的 IPv4 地址' },
                {
                  validator: (_, v) =>
                    v && v.split('.').every((p: string) => +p >= 0 && +p <= 255)
                      ? Promise.resolve()
                      : Promise.reject('IP 各段需在 0-255 之间')
                }
              ]}
              className="form-row-item form-row-ip"
            >
              <Input
                placeholder="192.168.1.100"
                prefix={<GlobalOutlined style={{ color: '#9ca3af' }} />}
                maxLength={15}
                allowClear
              />
            </Form.Item>

            <Form.Item
              name="port"
              label="端口"
              initialValue={3389}
              rules={[{ required: true }, { type: 'number', min: 1, max: 65535, message: '端口 1-65535' }]}
              className="form-row-item form-row-port"
            >
              <InputNumber
                placeholder={serverType === 'linux' ? '22' : '3389'}
                min={1}
                max={65535}
                style={{ width: '100%' }}
                prefix={<NumberOutlined style={{ color: '#9ca3af', marginRight: 4 }} />}
              />
            </Form.Item>
          </div>
        </div>

        <div className="form-section">
          <div className="form-section-title">
            <LockOutlined />
            安全凭证
          </div>

          <div className="form-row">
            <Form.Item
              name="username"
              label="用户名"
              rules={[{ required: true, message: '请输入用户名' }, { max: 128 }]}
              className="form-row-item form-row-user"
            >
              <Input
                placeholder={serverType === 'linux' ? 'root' : 'Administrator'}
                prefix={<UserOutlined style={{ color: '#9ca3af' }} />}
                maxLength={128}
                allowClear
              />
            </Form.Item>

            <Form.Item
              name="password"
              label={isEdit ? '密码（留空不修改）' : '密码（可选）'}
              rules={isEdit ? [] : [{ required: false }]}
              className="form-row-item form-row-password"
              extra={isEdit ? '留空则不修改密码' : '留空则连接时使用设置中的全局默认密码（如有）'}
            >
              <Input.Password
                placeholder={isEdit ? '留空则不修改密码' : (serverType === 'linux' ? '输入服务器登录密码，可留空用默认密码' : '输入远程桌面密码，可留空用默认密码')}
                prefix={<LockOutlined style={{ color: '#9ca3af' }} />}
                maxLength={128}
              />
            </Form.Item>
          </div>
        </div>

        <div className="form-section">
          <div className="form-section-title">
            <CloudServerOutlined />
            腾讯云轻量应用服务器（选填）
          </div>

          <Form.Item
            name="cloudInstanceId"
            label="实例 ID"
            extra="填写实例 ID 并配合下方 SecretId / SecretKey 后，可在连接列表右侧显示到期时间并一键重启；不启用腾讯云功能请留空"
            rules={[
              {
                validator: (_, v) => {
                  const s = String(v || '').trim()
                  if (!s) return Promise.resolve()
                  return /^(?:[a-z][a-z0-9-]*\/)?lhins-[a-z0-9]+$/i.test(s)
                    ? Promise.resolve()
                    : Promise.reject('格式应为 lhins-xxxxxxxx（轻量应用服务器）')
                }
              }
            ]}
          >
            <Input
              placeholder="lhins-xxxxxxxx（留空不启用）"
              prefix={<CloudServerOutlined style={{ color: '#9ca3af' }} />}
              maxLength={80}
              allowClear
            />
          </Form.Item>

          <Form.Item
            name="cloudRegion"
            label="实例地域"
            extra="实例所在的地域；实例 ID 已带 ap-shanghai/lhins-xxx 前缀时以 ID 前缀为准"
          >
            <Select options={CLOUD_REGION_OPTIONS} showSearch optionFilterProp="label" />
          </Form.Item>

          <Form.Item
            name="cloudSecretId"
            label="SecretId"
            dependencies={['cloudInstanceId']}
            rules={[
              {
                validator: (_, v) => {
                  const id = String(form.getFieldValue('cloudInstanceId') || '').trim()
                  const sid = String(v || '').trim()
                  if (!id || !sid) {
                    // 实例 ID 留空 = 不启用腾讯云功能，保存时会自动忽略并清空 SecretId
                    return id && !sid
                      ? Promise.reject('填写实例 ID 后需填写 SecretId（或清空实例 ID 停用）')
                      : Promise.resolve()
                  }
                  if (/\s/.test(sid)) return Promise.reject('SecretId 不能包含空格')
                  return Promise.resolve()
                }
              }
            ]}
          >
            <Input placeholder="AKID..." maxLength={128} allowClear autoComplete="off" />
          </Form.Item>

          <Form.Item
            name="cloudSecretKey"
            label={
              <span>
                SecretKey
                {keyAlreadySaved && (
                  <Tag color="success" style={{ marginLeft: 8, fontWeight: 400 }}>已随连接保存</Tag>
                )}
              </span>
            }
            dependencies={['cloudInstanceId', 'cloudSecretId']}
            extra="每台服务器各自填写，随连接数据（共享数据源）一起同步到其它电脑；已保存的 SecretKey 不回显明文"
            rules={[
              {
                validator: (_, v) => {
                  const id = String(form.getFieldValue('cloudInstanceId') || '').trim()
                  const sid = String(form.getFieldValue('cloudSecretId') || '').trim()
                  if (!id || !sid) return Promise.resolve()
                  const key = String(v || '').trim()
                  if (key) return /\s/.test(key) ? Promise.reject('SecretKey 不能包含空格') : Promise.resolve()
                  if (isEdit && keyAlreadySaved && originalCloudSecretId === sid) return Promise.resolve()
                  return Promise.reject('请填写 SecretKey')
                }
              }
            ]}
          >
            <Input.Password
              placeholder={keyAlreadySaved ? '留空表示不修改已保存的 SecretKey' : '请输入 SecretKey'}
              maxLength={128}
              autoComplete="new-password"
            />
          </Form.Item>
        </div>
      </Form>
    </Modal>
  )
}

export default ConnectionForm
