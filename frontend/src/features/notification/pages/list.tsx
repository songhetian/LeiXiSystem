'use client';

import { notifyError } from '@/lib/request';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Message,
  Card,
  Tag,
  Button,
  Space,
  Modal,
  Form,
  Input,
  Select,
  Radio,
} from '@arco-design/web-react';
import { IconRight } from '@arco-design/web-react/icon';
import PageContainer from '@/components/PageContainer';
import DataState from '@/components/DataState';
import { notificationApi, Notification } from '@/services/notification';
import { systemApi, SysUser } from '@/services/system';
import { useDepartments } from '@/hooks/use-departments';
import { usePermission } from '@/hooks/use-permission';
import { useCachedData } from '@/hooks/use-cached-data';
import { fetchAllPages } from '@/lib/fetch-all';
import { formatDateTime } from '@/lib/format';
import { notificationTypeMeta, notificationTargetPath } from '@/lib/notification-meta';

const EMPTY_NOTIFICATIONS: Notification[] = [];

const typeOptions = [
  { label: '审批', value: 'approval' },
  { label: '系统', value: 'system' },
  { label: '考勤', value: 'attendance' },
  { label: '公告', value: 'broadcast' },
  { label: '通知', value: 'notice' },
];

export default function NotificationsPage() {
  const router = useRouter();
  const { can } = usePermission();
  const [sendVisible, setSendVisible] = useState(false);
  const [sendLoading, setSendLoading] = useState(false);
  const { departments } = useDepartments();
  const [users, setUsers] = useState<SysUser[]>([]);
  const [sendForm] = Form.useForm();

  // 通知列表
  const { data: listRes, loading, error: listError, revalidate: listRevalidate } = useCachedData<{
    code: number;
    data?: { list: Notification[]; total: number };
  }>(
    'notification:list:1:50',
    async () => {
      const res = await notificationApi.list({ page: 1, pageSize: 50 });
      return { code: res.code, data: res.data ?? undefined };
    },
    { staleTime: 30_000 },
  );
  const data = listRes?.code === 0 && listRes.data ? listRes.data.list : EMPTY_NOTIFICATIONS;
  const total = listRes?.code === 0 && listRes.data ? listRes.data.total : 0;

  // 未读数
  const { data: unreadRes, revalidate: unreadRevalidate } = useCachedData<{
    code: number;
    data?: { count: number };
  }>(
    'notification:unread',
    async () => {
      const res = await notificationApi.unreadCount();
      return { code: res.code, data: res.data ?? undefined };
    },
    { staleTime: 20_000 },
  );
  const unread = unreadRes?.code === 0 && unreadRes.data ? unreadRes.data.count : 0;

  const refresh = () => {
    void listRevalidate();
    void unreadRevalidate();
  };

  const openSend = async () => {
    setSendVisible(true);
    sendForm.resetFields();
    sendForm.setFieldValue('targetType', 'all');
    sendForm.setFieldValue('type', 'notice');
    try {
      // 收件人候选必须取全量：后端 pageSize 上限 100，只取第一页会让收件人缺人
      const list = await fetchAllPages<SysUser>(async (page, pageSize) => {
        const res = await systemApi.listUsers({ page, pageSize });
        return { list: res.data?.list ?? [], total: res.data?.total ?? 0 };
      });
      setUsers(list);
    } catch (e) {
      // 目标数据加载失败不阻塞表单填写
    }
  };

  const handleSend = async () => {
    try {
      const values = await sendForm.validate();
      setSendLoading(true);
      const params: any = {
        title: values.title,
        content: values.content,
        type: values.type || 'notice',
        targetType: values.targetType,
      };
      if (values.targetType === 'department') params.departmentIds = values.departmentIds || [];
      if (values.targetType === 'user') params.userIds = values.userIds || [];
      const res = await notificationApi.send(params);
      if (res.code === 0) {
        Message.success('发送成功');
        setSendVisible(false);
        refresh();
      } else {
        notifyError(res, '发送失败');
      }
    } catch (e) {
      Message.error('发送失败');
    } finally {
      setSendLoading(false);
    }
  };

  const handleReadAll = async () => {
    try {
      const res = await notificationApi.markAllRead();
      if (res.code === 0) {
        Message.success('已全部标记为已读');
        refresh();
      } else {
        notifyError(res, '操作失败');
      }
    } catch (e) {
      Message.error('操作失败');
    }
  };

  /**
   * 点击通知：先标已读，再跳到对应业务对象。
   * 跳转与已读彼此独立 —— 标已读失败不能拦住用户去办正事。
   */
  const handleOpen = async (item: Notification) => {
    const target = notificationTargetPath(item);
    if (!item.read) {
      try {
        const res = await notificationApi.markRead(item.id);
        if (res.code === 0) refresh();
      } catch (e) {
        // 忽略单条已读失败
      }
    }
    if (target) router.push(target);
  };

  const subtitle = total > 0
    ? `共 ${total} 条${unread > 0 ? `，${unread} 条待处理` : '，已全部读完'}`
    : undefined;

  return (
    <PageContainer
      title="我的通知"
      subTitle={subtitle}
      action={
        <Space>
          {/* 未读数只在顶栏铃铛显示一次；页内再放一枚红点会出现两个"2" */}
          {can('system:notification:send') && (
            <Button size="small" type="primary" onClick={openSend}>
              发送通知
            </Button>
          )}
          <Button size="small" onClick={handleReadAll} disabled={unread === 0}>
            全部已读
          </Button>
        </Space>
      }
    >
      <Card>
        <DataState
          loading={loading}
          error={listError}
          onRetry={listRevalidate}
          isEmpty={data.length === 0}
          emptyText="暂无通知"
        >
          {/* 不再用 Arco <List> 兜一层：List.Item 自带分隔线，行内再画一条就出现
              「两层边框文字贴边」；这里用单层容器 + 单条分隔线，内边距一次给足 */}
          <div className="lx-notice-list">
            {data.map((item) => {
              const meta = notificationTypeMeta(item.type);
              const target = notificationTargetPath(item);
              return (
                <button
                  type="button"
                  key={item.id}
                  className={`lx-notice-row${item.read ? '' : ' is-unread'}${target ? ' is-linked' : ''}`}
                  onClick={() => void handleOpen(item)}
                  aria-label={
                    target
                      ? `${meta.label}：${item.title}（点击查看详情）`
                      : `${meta.label}：${item.title}${item.read ? '' : '（未读，点击标记为已读）'}`
                  }
                >
                  <span className="lx-notice-dot" aria-hidden="true" />
                  <span className="lx-notice-body">
                    <span className="lx-notice-line">
                      <span className="lx-notice-title">{item.title}</span>
                      <Tag color={meta.color} size="small" className="lx-notice-tag">
                        {meta.label}
                      </Tag>
                    </span>
                    {item.content ? <span className="lx-notice-desc">{item.content}</span> : null}
                  </span>
                  <span className="lx-notice-time">{formatDateTime(item.createdAt)}</span>
                  {target ? <IconRight className="lx-notice-arrow" /> : null}
                </button>
              );
            })}
          </div>
        </DataState>
      </Card>

      {/* 发送通知弹窗 */}
      <Modal
        title="发送通知"
        visible={sendVisible}
        onCancel={() => setSendVisible(false)}
        onOk={handleSend}
        confirmLoading={sendLoading}
        okText="发送"
        cancelText="取消"
      >
        <Form form={sendForm} layout="vertical">
          <Form.Item label="标题" field="title" rules={[{ required: true, message: '请输入通知标题' }]}>
            <Input placeholder="请输入通知标题" maxLength={120} />
          </Form.Item>
          <Form.Item label="内容" field="content">
            <Input.TextArea placeholder="请输入通知内容（可选）" rows={3} maxLength={500} />
          </Form.Item>
          <Form.Item label="类型" field="type">
            <Select options={typeOptions} placeholder="请选择类型" />
          </Form.Item>
          <Form.Item label="接收范围" field="targetType" rules={[{ required: true, message: '请选择接收范围' }]}>
            <Radio.Group>
              <Radio value="all">全员</Radio>
              <Radio value="department">指定部门</Radio>
              <Radio value="user">指定人员</Radio>
            </Radio.Group>
          </Form.Item>
          <Form.Item noStyle shouldUpdate>
            {() => {
              const targetType = sendForm.getFieldValue('targetType');
              if (targetType === 'department') {
                return (
                  <Form.Item
                    label="接收部门"
                    field="departmentIds"
                    rules={[{ required: true, type: 'array', message: '请选择接收部门' }]}
                  >
                    <Select
                      mode="multiple"
                      placeholder="请选择接收部门"
                      options={departments.map((d) => ({ label: d.name, value: d.id }))}
                    />
                  </Form.Item>
                );
              }
              if (targetType === 'user') {
                return (
                  <Form.Item
                    label="接收人员"
                    field="userIds"
                    rules={[{ required: true, type: 'array', message: '请选择接收人员' }]}
                  >
                    <Select
                      mode="multiple"
                      placeholder="请选择接收人员"
                      options={users.map((u) => ({ label: u.name || u.username, value: u.id }))}
                    />
                  </Form.Item>
                );
              }
              return null;
            }}
          </Form.Item>
        </Form>
      </Modal>
    </PageContainer>
  );
}
