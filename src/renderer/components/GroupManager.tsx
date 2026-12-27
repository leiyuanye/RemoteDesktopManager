/**
 * 分组管理弹窗
 * 支持重命名分组、删除分组（成员连接自动移动到「未分组」）
 */

import { useState } from 'react'
import { Button, Input, Empty, Modal, message } from 'antd'
import { EditOutlined, DeleteOutlined, FolderOutlined, PlusOutlined } from '@ant-design/icons'

export interface GroupManagerProps {
  visible: boolean
  /** 分组名 → 连接数（不含「未分组」时由调用方过滤） */
  groups: Array<{ name: string; count: number }>
  onClose: () => void
  /** 分组结构变化后通知外部刷新列表 */
  onChanged: () => void
}

export default function GroupManager({ visible, groups, onClose, onChanged }: GroupManagerProps) {
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)
  const [messageApi, contextHolder] = message.useMessage()

  if (!visible) return null

  const handleCreate = async () => {
    const name = newName.trim()
    if (!name) {
      messageApi.warning('请输入分组名')
      return
    }
    if (groups.some((g) => g.name === name)) {
      messageApi.error(`分组「${name}」已存在`)
      return
    }
    if (typeof window.rdm?.group?.create !== 'function') {
      messageApi.error('该功能尚未加载，请完全关闭软件后重新启动再试')
      return
    }
    setBusy(true)
    try {
      const r = await window.rdm.group.create(name)
      if (r.success) {
        messageApi.success(`已创建分组「${name}」，可在新建连接时选择`)
        setNewName('')
        onChanged()
      } else {
        messageApi.error(r.error || '创建失败')
      }
    } catch (e) {
      messageApi.error(`创建异常: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  const handleRename = async (oldName: string) => {
    const target = renameValue.trim()
    if (!target) {
      messageApi.warning('请输入新分组名')
      return
    }
    if (target === oldName) {
      setRenaming(null)
      return
    }
    if (groups.some((g) => g.name === target)) {
      messageApi.error(`分组「${target}」已存在`)
      return
    }
    setBusy(true)
    try {
      const r = await window.rdm.group.rename(oldName, target)
      if (r.success) {
        messageApi.success(`已重命名，${r.data?.changed ?? 0} 条连接同步更新`)
        setRenaming(null)
        onChanged()
      } else {
        messageApi.error(r.error || '重命名失败')
      }
    } catch (e) {
      messageApi.error(`重命名异常: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = (name: string) => {
    Modal.confirm({
      title: '删除分组',
      content: `确定删除分组「${name}」吗？该分组下的连接将移动到「未分组」，不会被删除。`,
      okText: '删除分组',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        const r = await window.rdm.group.delete(name)
        if (r.success) {
          messageApi.success(`已删除分组，${r.data?.changed ?? 0} 条连接移至未分组`)
          onChanged()
        } else {
          messageApi.error(r.error || '删除失败')
        }
      }
    })
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content group-manager-modal" onClick={(e) => e.stopPropagation()}>
        {contextHolder}
        <div className="modal-header">
          <FolderOutlined className="modal-icon" />
          <h3>分组管理</h3>
        </div>

        <div className="group-manager-create">
          <Input
            size="small"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onPressEnter={() => void handleCreate()}
            placeholder="输入新分组名，如：生产环境"
            maxLength={30}
          />
          <Button size="small" type="primary" icon={<PlusOutlined />} loading={busy} onClick={() => void handleCreate()}>
            新建分组
          </Button>
        </div>

        <div className="group-manager-list">
          {groups.length === 0 ? (
            <Empty description="暂无分组，可在新建/编辑连接时填写分组名" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          ) : (
            groups.map((g) => (
              <div className="group-manager-row" key={g.name}>
                {renaming === g.name ? (
                  <>
                    <Input
                      size="small"
                      value={renameValue}
                      autoFocus
                      onChange={(e) => setRenameValue(e.target.value)}
                      onPressEnter={() => void handleRename(g.name)}
                      placeholder="新分组名"
                    />
                    <Button size="small" type="primary" disabled={busy} onClick={() => void handleRename(g.name)}>
                      确定
                    </Button>
                    <Button size="small" onClick={() => setRenaming(null)}>
                      取消
                    </Button>
                  </>
                ) : (
                  <>
                    <span className="group-manager-name">
                      <FolderOutlined /> {g.name}
                    </span>
                    <span className="group-manager-count">{g.count} 条</span>
                    <Button
                      size="small"
                      icon={<EditOutlined />}
                      onClick={() => {
                        setRenaming(g.name)
                        setRenameValue(g.name)
                      }}
                    >
                      重命名
                    </Button>
                    <Button size="small" danger icon={<DeleteOutlined />} onClick={() => handleDelete(g.name)}>
                      删除
                    </Button>
                  </>
                )}
              </div>
            ))
          )}
        </div>

        <div className="group-manager-tip">
          提示：新建的空分组会一直保留；重命名会同步更新该分组下所有连接；删除分组不会删除连接，成员将移动到「未分组」。
        </div>

        <div className="modal-actions">
          <Button onClick={onClose}>关闭</Button>
        </div>
      </div>
    </div>
  )
}
