'use client';

import { useMemo, useState } from 'react';
import { Message, Modal, Button, Select, Input, Space } from '@arco-design/web-react';
import PageContainer from '@/components/PageContainer';
import StatusTag from '@/components/StatusTag';
import ProTable from '@/components/ProTable';
import LocationMapPicker from '@/components/LocationMapPicker';
import { PermissionGate } from '@/components/PermissionGate';
import { notifyError } from '@/lib/request';
import type { ProTableColumn } from '@/components/ProTable';
import {
  attendanceLocationApi,
  employeeApi,
  AttendanceLocation,
  AttendanceLocationCreateDto,
  AttendanceLocationUpdateDto,
  AttendanceLocationStatsResult,
  PlaceSearchItem,
} from '@/services/employee';
import { usePermission } from '@/hooks/use-permission';
import { useCachedData } from '@/hooks/use-cached-data';
import { exportToExcel } from '@/lib/excel';
import { todayStr } from '@/lib/format';

/** 工作类型中文映射 */
const WORK_TYPE_MAP: Record<string, { label: string; color: string }> = {
  office: { label: '办公', color: 'info' },
  home: { label: '居家', color: 'purple' },
  field: { label: '外勤', color: 'warning' },
};

// 启用/停用状态统一走公共 StatusTag
const ENABLED_STATUS_MAP: Record<string, { label: string; color: string }> = {
  enabled: { label: '启用', color: 'success' },
  disabled: { label: '停用', color: 'default' },
};
const WORK_TYPE_OPTIONS = [
  { value: 'office', label: '办公' },
  { value: 'home', label: '居家' },
  { value: 'field', label: '外勤' },
];

interface LocationListEnvelope {
  code: number;
  message?: string;
  data?: { list: AttendanceLocation[] };
}

export default function LocationsPage() {
  const { can } = usePermission();
  // 打卡定位写操作（新建/编辑/启停/删除）→ attendance:location:manage（挂考勤模块），按钮无权限不渲染
  const canManage = can('attendance:location:manage');

  const [modalVisible, setModalVisible] = useState(false);
  const [modalLoading, setModalLoading] = useState(false);
  const [editingLocation, setEditingLocation] = useState<AttendanceLocation | null>(null);

  // 表单字段
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [radius, setRadius] = useState('');
  const [workType, setWorkType] = useState('office');
  const [enabled, setEnabled] = useState(true);

  // 高德地点搜索
  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchResults, setSearchResults] = useState<PlaceSearchItem[]>([]);

  // 打卡点人员统计与分配
  const [staffLocation, setStaffLocation] = useState<AttendanceLocation | null>(null);
  const [staffModalVisible, setStaffModalVisible] = useState(false);
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<number[]>([]);
  const [staffSubmitting, setStaffSubmitting] = useState(false);

  // SWR 缓存：打卡定位全量列表共享缓存；增删改后 revalidate 刷新
  const { data: res, loading, error, revalidate } = useCachedData<LocationListEnvelope>(
    'employee:attendance-locations',
    () => attendanceLocationApi.list(),
    { staleTime: 30_000 },
  );
  const data = res?.code === 0 && res.data ? res.data.list : [];

  // 打卡点人数统计（按打卡点分组 + 人员明细）
  const { data: statsRes, revalidate: revalidateStats } = useCachedData<AttendanceLocationStatsResult>(
    'employee:attendance-locations:stats',
    () => attendanceLocationApi.stats(),
    { staleTime: 30_000 },
  );
  const stats = statsRes?.code === 0 ? statsRes.data : undefined;

  // 在职员工选项（用于把员工分配到打卡点）
  const { data: employeesRes } = useCachedData<{
    code: number;
    data?: Array<{ id: number; name: string; employeeNo: string; departmentId?: number }>;
  }>('employee:options', () => employeeApi.getOptions(), { staleTime: 60_000 });
  const employeeOptions = employeesRes?.code === 0 ? employeesRes.data ?? [] : [];

  const staffLocationStats = useMemo(
    () => stats?.locations.find((l) => l.id === staffLocation?.id),
    [stats, staffLocation],
  );
  const assignedEmployees = staffLocationStats?.employees ?? [];
  const locationNameByEmployee = useMemo(() => {
    const map = new Map<number, string>();
    stats?.locations.forEach((loc) => loc.employees.forEach((emp) => map.set(emp.id, loc.name)));
    return map;
  }, [stats]);

  const handleAdd = () => {
    if (!canManage) return;
    setEditingLocation(null);
    setName('');
    setAddress('');
    setLatitude('');
    setLongitude('');
    setRadius('100');
    setWorkType('office');
    setEnabled(true);
    setSearchKeyword('');
    setSearchResults([]);
    setModalVisible(true);
  };

  const handleEdit = (record: AttendanceLocation) => {
    if (!canManage) return;
    setEditingLocation(record);
    setName(record.name);
    setAddress(record.address || '');
    setLatitude(String(record.latitude));
    setLongitude(String(record.longitude));
    setRadius(String(record.radius ?? 100));
    setWorkType(record.workType || 'office');
    setEnabled(record.enabled);
    setSearchKeyword('');
    setSearchResults([]);
    setModalVisible(true);
  };

  const handlePlaceSearch = async () => {
    const keyword = searchKeyword.trim();
    if (!keyword) {
      Message.warning('请输入地点名称或地址关键词');
      return;
    }
    setSearchLoading(true);
    try {
      const result = await attendanceLocationApi.placeSearch(keyword);
      if (result.code === 0) {
        const list = result.data ?? [];
        setSearchResults(list);
        if (list.length === 0) Message.info('未找到匹配地点，可换个关键词或手动填写坐标');
      } else {
        notifyError(result, '地点搜索失败');
      }
    } catch (e) {
      notifyError(e, '地点搜索失败');
    } finally {
      setSearchLoading(false);
    }
  };

  const handlePickPlace = (place: PlaceSearchItem) => {
    if (!name.trim()) setName(place.name);
    const fullAddress = [place.city, place.district, place.address].filter(Boolean).join(' ');
    setAddress(fullAddress || place.name);
    setLatitude(String(place.latitude));
    setLongitude(String(place.longitude));
    setSearchResults([]);
  };

  const openStaffModal = (record: AttendanceLocation) => {
    setStaffLocation(record);
    setSelectedEmployeeIds([]);
    setStaffModalVisible(true);
    revalidateStats();
  };

  const handleAssignSelected = async () => {
    if (!staffLocation) return;
    if (selectedEmployeeIds.length === 0) {
      Message.warning('请先选择要加入的员工');
      return;
    }
    setStaffSubmitting(true);
    try {
      const result = await attendanceLocationApi.assignEmployees(
        staffLocation.id,
        selectedEmployeeIds,
        'assign',
      );
      if (result.code === 0) {
        Message.success(`已加入 ${result.data?.count ?? selectedEmployeeIds.length} 名员工`);
        setSelectedEmployeeIds([]);
        revalidate();
        revalidateStats();
      } else {
        notifyError(result, '分配失败');
      }
    } catch (e) {
      notifyError(e, '分配失败');
    } finally {
      setStaffSubmitting(false);
    }
  };

  const handleRemoveEmployee = async (employeeId: number) => {
    if (!staffLocation) return;
    try {
      const result = await attendanceLocationApi.assignEmployees(staffLocation.id, [employeeId], 'remove');
      if (result.code === 0) {
        Message.success('已移出该打卡点');
        revalidate();
        revalidateStats();
      } else {
        notifyError(result, '移出失败');
      }
    } catch (e) {
      notifyError(e, '移出失败');
    }
  };

  const handleToggleEnabled = async (record: AttendanceLocation) => {
    if (!canManage) return;
    try {
      const res = await attendanceLocationApi.update(record.id, { enabled: !record.enabled });
      if (res.code === 0) {
        Message.success(record.enabled ? '已停用该定位' : '已启用该定位');
        revalidate();
        revalidateStats();
      } else {
        notifyError(res, '操作失败');
      }
    } catch (e) {
      notifyError(e, '操作失败');
    }
  };

  const handleDelete = (record: AttendanceLocation) => {
    if (!canManage) return;
    Modal.confirm({
      title: '确认删除',
      content: `确定要删除打卡定位「${record.name}」吗？删除后不可恢复。`,
      onOk: async () => {
        try {
          const res = await attendanceLocationApi.remove(record.id);
          if (res.code === 0) {
            Message.success('删除成功');
            revalidate();
            revalidateStats();
          } else {
            notifyError(res, '删除失败');
          }
        } catch (e) {
          notifyError(e, '删除失败');
        }
      },
    });
  };

  const handleModalOk = async () => {
    if (!name.trim()) {
      Message.warning('请填写定位名称');
      return;
    }
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (latitude === '' || Number.isNaN(lat)) {
      Message.warning('请填写有效纬度');
      return;
    }
    if (longitude === '' || Number.isNaN(lng)) {
      Message.warning('请填写有效经度');
      return;
    }
    setModalLoading(true);
    try {
      const dto: AttendanceLocationCreateDto | AttendanceLocationUpdateDto = {
        name: name.trim(),
        address: address.trim() || undefined,
        latitude: lat,
        longitude: lng,
        radius: radius === '' ? undefined : Math.max(0, Math.round(Number(radius) || 0)),
        workType,
        enabled,
      };
      let res;
      if (editingLocation) {
        res = await attendanceLocationApi.update(editingLocation.id, dto);
      } else {
        res = await attendanceLocationApi.create(dto as AttendanceLocationCreateDto);
      }
      if (res.code === 0) {
        Message.success(editingLocation ? '修改成功' : '创建成功');
        setModalVisible(false);
        revalidate();
        revalidateStats();
      } else {
        notifyError(res, '操作失败');
      }
    } catch (e) {
      notifyError(e, '操作失败');
    } finally {
      setModalLoading(false);
    }
  };

  const handleExport = async () => {
    if (!(await exportToExcel(
      `打卡定位_${todayStr()}.xlsx`,
      '打卡定位',
      [
        { title: '名称', dataIndex: 'name' },
        { title: '地址', value: (l: AttendanceLocation) => l.address || '' },
        { title: '纬度', value: (l: AttendanceLocation) => String(l.latitude) },
        { title: '经度', value: (l: AttendanceLocation) => String(l.longitude) },
        { title: '半径(米)', value: (l: AttendanceLocation) => l.radius },
        { title: '打卡人数', value: (l: AttendanceLocation) => l.employeeCount ?? 0 },
        { title: '工作类型', value: (l: AttendanceLocation) => WORK_TYPE_MAP[l.workType]?.label ?? l.workType },
        { title: '状态', value: (l: AttendanceLocation) => (l.enabled ? '启用' : '停用') },
      ],
      data,
    ))) {
      Message.info('当前没有可导出的打卡定位数据');
    }
  };

  const columns: ProTableColumn[] = [
    { title: '名称', dataIndex: 'name', width: 160 },
    { title: '地址', dataIndex: 'address', width: 220, ellipsis: true, render: (v: string) => v || '--' },
    { title: '纬度', dataIndex: 'latitude', width: 110, render: (v: number | string) => String(v) },
    { title: '经度', dataIndex: 'longitude', width: 110, render: (v: number | string) => String(v) },
    { title: '半径(米)', dataIndex: 'radius', width: 100 },
    {
      title: '工作类型',
      dataIndex: 'workType',
      width: 100,
      render: (v: string) => {
        const map = WORK_TYPE_MAP[v];
        // 工作类型标签统一走公共 StatusTag
        return map ? <StatusTag status={v} statusMap={{ [v]: map }} /> : v;
      },
    },
    {
      title: '打卡人数',
      dataIndex: 'employeeCount',
      width: 130,
      render: (_: any, record: AttendanceLocation) => (
        <Space size={4}>
          <span>{record.employeeCount ?? 0} 人</span>
          <Button size="small" type="text" onClick={() => openStaffModal(record)}>
            {canManage ? '分配' : '查看'}
          </Button>
        </Space>
      ),
    },
    {
      title: '状态',
      dataIndex: 'enabled',
      width: 90,
      render: (v: boolean) => <StatusTag status={v ? 'enabled' : 'disabled'} statusMap={ENABLED_STATUS_MAP} />,
    },
    {
      title: '操作',
      fixed: 'right',
      dataIndex: 'actions',
      width: 200,
      render: (_: any, record: AttendanceLocation) => (
        <PermissionGate code="attendance:location:manage">
          <Space size={4}>
            <Button size="small" type="text" onClick={() => handleEdit(record)}>编辑</Button>
            <Button size="small" type="text" onClick={() => handleToggleEnabled(record)}>
              {record.enabled ? '停用' : '启用'}
            </Button>
            <Button size="small" type="text" status="danger" onClick={() => handleDelete(record)}>删除</Button>
          </Space>
        </PermissionGate>
      ),
    },
  ];

  const parsedLat = latitude.trim() !== '' ? Number(latitude) : undefined;
  const parsedLng = longitude.trim() !== '' ? Number(longitude) : undefined;
  const mapLatitude = parsedLat !== undefined && Number.isFinite(parsedLat) ? parsedLat : undefined;
  const mapLongitude = parsedLng !== undefined && Number.isFinite(parsedLng) ? parsedLng : undefined;

  return (
    <PageContainer>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <div className="rounded border bg-white p-4">
          <div className="text-xs text-text-3">打卡点总数</div>
          <div className="text-2xl font-semibold mt-1">{stats?.totalLocations ?? data.length}</div>
        </div>
        <div className="rounded border bg-white p-4">
          <div className="text-xs text-text-3">在职员工</div>
          <div className="text-2xl font-semibold mt-1">{stats?.totalEmployees ?? 0}</div>
        </div>
        <div className="rounded border bg-white p-4">
          <div className="text-xs text-text-3">已分配打卡点</div>
          <div className="text-2xl font-semibold mt-1">{stats?.assignedCount ?? 0}</div>
        </div>
        <div className="rounded border bg-white p-4">
          <div className="text-xs text-text-3">未分配员工</div>
          <div className="text-2xl font-semibold mt-1">{stats?.unassignedCount ?? 0}</div>
        </div>
      </div>

      <ProTable
        columns={columns}
        data={data}
        rowKey="id"
        loading={loading}
        error={error}
        onRetry={revalidate}
        // 新建定位为写操作 → attendance:location:manage，无权限不渲染
        toolbar={
          canManage
            ? [
                {
                  key: 'add',
                  label: '+ 新建定位',
                  onClick: handleAdd,
                },
              ]
            : []
        }
        showExport
        onExport={handleExport}
        pagination={false}
        stripe
        emptyElement={<span className="p-8 inline-block text-text-3">暂无打卡定位，点击左上角新建</span>}
      />

      {/* 新建/编辑弹窗 */}
      <Modal
        title={editingLocation ? '编辑定位' : '新建定位'}
        visible={modalVisible}
        onOk={handleModalOk}
        onCancel={() => setModalVisible(false)}
        confirmLoading={modalLoading}
        okText="确定"
        cancelText="取消"
        style={{ width: 680 }}
        maskClosable={false}
      >
        <div className="flex flex-col gap-4 py-2 max-h-[75vh] overflow-y-auto pr-1">
          <div>
            <label className="block text-sm text-text-2 mb-1.5">搜索地点（高德地图）</label>
            <div className="flex gap-2">
              <Input
                value={searchKeyword}
                onChange={(v) => setSearchKeyword(v)}
                onPressEnter={handlePlaceSearch}
                placeholder="输入公司/大厦/园区名称或地址，如：张江高科地铁站"
                allowClear
              />
              <Button type="primary" loading={searchLoading} onClick={handlePlaceSearch}>
                搜索
              </Button>
            </div>
            <div className="text-xs text-text-3 mt-1.5">
              搜索选中地点后自动回填地址与经纬度，再选择打卡半径即可（类似钉钉打卡地点设置）。
            </div>
            {searchResults.length > 0 && (
              <div className="border rounded mt-2 max-h-44 overflow-y-auto">
                {searchResults.map((place, index) => (
                  <button
                    type="button"
                    key={`${place.name}-${index}`}
                    onClick={() => handlePickPlace(place)}
                    className="block w-full text-left px-3 py-2 hover:bg-fill-2 border-b last:border-b-0"
                  >
                    <div className="text-sm text-text-1">{place.name}</div>
                    <div className="text-xs text-text-3">
                      {[place.city, place.district, place.address].filter(Boolean).join(' ')}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="block text-sm text-text-2 mb-1.5">地图选点（可点击地图或拖动标记）</label>
            <LocationMapPicker
              latitude={mapLatitude}
              longitude={mapLongitude}
              radius={Number(radius) || 100}
              onChange={(lat, lng) => {
                setLatitude(String(lat));
                setLongitude(String(lng));
              }}
            />
          </div>

          <div>
            <label className="block text-sm text-text-2 mb-1.5">名称</label>
            <Input value={name} onChange={(v) => setName(v)} placeholder="如：总部大楼 / 居家办公 / 客户现场" maxLength={100} />
          </div>
          <div>
            <label className="block text-sm text-text-2 mb-1.5">地址</label>
            <Input value={address} onChange={(v) => setAddress(v)} placeholder="请输入详细地址" maxLength={255} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm text-text-2 mb-1.5">纬度（WGS-84）</label>
              <Input value={latitude} onChange={(v) => setLatitude(v)} placeholder="如 23.123456" />
            </div>
            <div>
              <label className="block text-sm text-text-2 mb-1.5">经度（WGS-84）</label>
              <Input value={longitude} onChange={(v) => setLongitude(v)} placeholder="如 113.123456" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm text-text-2 mb-1.5">半径(米)</label>
              <Input
                value={radius}
                onChange={(v) => setRadius(v.replace(/[^\d]/g, ''))}
                placeholder="默认 100"
                type="number"
              />
              <div className="flex gap-1.5 mt-1.5 flex-wrap">
                {[100, 200, 300, 500].map((r) => (
                  <Button
                    key={r}
                    size="mini"
                    type={radius === String(r) ? 'primary' : 'secondary'}
                    onClick={() => setRadius(String(r))}
                  >
                    {r}m
                  </Button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-sm text-text-2 mb-1.5">工作类型</label>
              <Select value={workType} onChange={(v) => setWorkType(String(v))} style={{ width: '100%' }} options={WORK_TYPE_OPTIONS} />
              <div className="text-xs text-text-3 mt-1.5">半径范围内可正常打卡，超出半径但 200 米内标记为可疑。</div>
            </div>
          </div>
          <div className="w-40">
            <label className="block text-sm text-text-2 mb-1.5">状态</label>
            <Select
              value={enabled ? 'true' : 'false'}
              onChange={(v) => setEnabled(String(v) === 'true')}
              style={{ width: '100%' }}
              options={[
                { value: 'true', label: '启用' },
                { value: 'false', label: '停用' },
              ]}
            />
          </div>
        </div>
      </Modal>

      {/* 打卡点人员统计与分配弹窗 */}
      <Modal
        title={staffLocation ? `打卡点人员 - ${staffLocation.name}` : '打卡点人员'}
        visible={staffModalVisible}
        onOk={handleAssignSelected}
        onCancel={() => setStaffModalVisible(false)}
        confirmLoading={staffSubmitting}
        okText="加入该打卡点"
        cancelText="关闭"
        style={{ width: 640 }}
        maskClosable={false}
        footer={
          canManage
            ? undefined
            : (
              <div className="flex justify-end">
                <Button onClick={() => setStaffModalVisible(false)}>关闭</Button>
              </div>
            )
        }
      >
        <div className="flex flex-col gap-3 py-2">
          <div className="text-sm text-text-2">
            该打卡点当前共 <span className="font-semibold text-text-1">{assignedEmployees.length}</span> 人
          </div>
          <div className="border rounded max-h-64 overflow-y-auto">
            {assignedEmployees.length === 0 ? (
              <div className="p-6 text-center text-text-3 text-sm">该打卡点暂无员工</div>
            ) : (
              assignedEmployees.map((emp) => (
                <div
                  key={emp.id}
                  className="flex items-center justify-between px-3 py-2 border-b last:border-b-0"
                >
                  <div>
                    <span className="text-sm text-text-1">{emp.name}</span>
                    <span className="text-xs text-text-3 ml-2">{emp.employeeNo}</span>
                    {emp.departmentName && (
                      <span className="text-xs text-text-3 ml-2">{emp.departmentName}</span>
                    )}
                    <span className="text-xs text-text-3 ml-2">
                      {({ office: '办公', home: '居家', any: '外勤/免检' } as Record<string, string>)[emp.punchPolicy] ?? emp.punchPolicy}
                    </span>
                  </div>
                  {canManage && (
                    <Button
                      size="small"
                      type="text"
                      status="danger"
                      onClick={() => handleRemoveEmployee(emp.id)}
                    >
                      移出
                    </Button>
                  )}
                </div>
              ))
            )}
          </div>
          {canManage && (
            <div>
              <label className="block text-sm text-text-2 mb-1.5">添加员工到该打卡点</label>
              <Select
                mode="multiple"
                showSearch
                allowClear
                value={selectedEmployeeIds}
                onChange={(v) => setSelectedEmployeeIds((v as Array<string | number>).map(Number))}
                placeholder="搜索姓名/工号选择员工（可多选）"
                style={{ width: '100%' }}
                options={employeeOptions.map((emp) => ({
                  value: emp.id,
                  label: `${emp.name}（${emp.employeeNo}）${
                    locationNameByEmployee.get(emp.id)
                      ? ` · 现属：${locationNameByEmployee.get(emp.id)}`
                      : ' · 未分配'
                  }`,
                }))}
              />
              <div className="text-xs text-text-3 mt-1.5">
                加入后会从原打卡点移入当前打卡点；仅在职员工生效。
              </div>
            </div>
          )}
          {stats && stats.unassignedCount > 0 && (
            <div className="text-xs text-text-3">
              当前还有 {stats.unassignedCount} 名在职员工未分配打卡点，可在上方搜索姓名添加。
            </div>
          )}
        </div>
      </Modal>
    </PageContainer>
  );
}