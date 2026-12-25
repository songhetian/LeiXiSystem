import request from '@/lib/request';

export interface SalaryItem {
  id: number;
  code: string;
  name: string;
  type: 'fixed' | 'per_day' | 'per_hour' | 'formula' | 'deduction';
  amount?: number;
  rate?: number;
  formula?: string;
  status: 'active' | 'inactive';
  description?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SalaryItemListParams {
  page?: number;
  pageSize?: number;
  status?: string;
  type?: string;
  keyword?: string;
}

export interface CreateSalaryItemParams {
  code: string;
  name: string;
  type: string;
  amount?: number;
  rate?: number;
  formula?: string;
  description?: string;
}

export interface UpdateSalaryItemParams {
  name?: string;
  type?: string;
  amount?: number;
  rate?: number;
  formula?: string;
  status?: string;
  description?: string;
}

export interface PayrollRun {
  id: number;
  month: string;
  status: 'draft' | 'confirmed' | 'published' | 'recalled';
  totalEmployees: number;
  totalAmount: number;
  createdBy?: number;
  createdByName?: string;
  confirmedBy?: number;
  confirmedByName?: string;
  publishedBy?: number;
  publishedByName?: string;
  createdAt: string;
  confirmedAt?: string | null;
  publishedAt?: string | null;
  recalledAt?: string | null;
  remark?: string;
}

export interface PayrollRunListParams {
  page?: number;
  pageSize?: number;
  month?: string;
  status?: string;
}

export interface CreatePayrollRunParams {
  month: string;
  remark?: string;
}

/** 算薪明细项（对应后端 PayrollDetail 记录） */
export interface PayrollDetailItem {
  code: string;
  name: string;
  amount: number;
}

/** 算薪调整项（对应后端 PayrollAdjustment 记录） */
export interface PayrollAdjustmentItem {
  id: number;
  itemCode: string;
  amount: number;
  reason: string;
  createdAt: string;
}

/** 算薪批次中单个员工的明细汇总（后端 getRunDetails 返回） */
export interface PayrollEmployeeDetail {
  employee: {
    id: number;
    employeeNo: string;
    name: string;
    departmentId?: number | null;
  };
  items: PayrollDetailItem[];
  adjustments: PayrollAdjustmentItem[];
  total: number;
}

/** 算薪批次明细（后端 GET /payroll/runs/:id/details 返回） */
export interface PayrollRunDetails {
  run: PayrollRun;
  employees: PayrollEmployeeDetail[];
}

export interface AdjustPayrollRunParams {
  employeeId: number;
  itemCode: string;
  itemName?: string;
  amount: number;
  reason: string;
}

export interface ListResult<T> {
  code: number;
  message?: string;
  data?: {
    list: T[];
    total: number;
    page: number;
    pageSize: number;
  };
}

export interface DetailResult<T> {
  code: number;
  message?: string;
  data?: T;
}

export const payrollApi = {
  getSalaryItems(params: SalaryItemListParams = {}): Promise<ListResult<SalaryItem>> {
    return request.get('/payroll/items', { params });
  },

  createSalaryItem(params: CreateSalaryItemParams): Promise<DetailResult<{ id: number }>> {
    return request.post('/payroll/items', params);
  },

  updateSalaryItem(id: number, params: UpdateSalaryItemParams): Promise<DetailResult<SalaryItem>> {
    // 后端更新走 PUT；PATCH /payroll/items/:id 是「启用/停用」，用错会静默改错字段
    return request.put(`/payroll/items/${id}`, params);
  },

  getPayrollRuns(params: PayrollRunListParams = {}): Promise<ListResult<PayrollRun>> {
    return request.get('/payroll/runs', { params });
  },

  createPayrollRun(params: CreatePayrollRunParams): Promise<DetailResult<PayrollRun>> {
    return request.post('/payroll/runs', params);
  },

  getPayrollRunDetails(id: number): Promise<DetailResult<PayrollRunDetails>> {
    return request.get(`/payroll/runs/${id}/details`);
  },

  /** 导出批次明细（后端生成带导出水印的 Excel） */
  exportPayrollRunDetails(id: number): Promise<Blob> {
    return request.get(`/payroll/runs/${id}/details/export`, { responseType: 'blob' });
  },

  confirmPayrollRun(id: number, checkedEmployeeIds: number[]): Promise<DetailResult<PayrollRun>> {
    // 后端确认前置校验：必须带至少 3 名抽检员工（confirmRunSchema），
    // 此前这里发空 body，确认按钮永远被 400 挡回
    return request.post(`/payroll/runs/${id}/confirm`, { checkedEmployeeIds });
  },

  publishPayrollRun(id: number): Promise<DetailResult<PayrollRun>> {
    return request.post(`/payroll/runs/${id}/publish`, {});
  },

  recallPayrollRun(id: number): Promise<DetailResult<PayrollRun>> {
    return request.post(`/payroll/runs/${id}/recall`, {});
  },

  adjustPayrollRun(id: number, params: AdjustPayrollRunParams): Promise<DetailResult<any>> {
    return request.post(`/payroll/runs/${id}/adjust`, params);
  },

  // ===== 参保管理（社保公积金） =====

  getInsurancePlans(): Promise<ListResult<SocialInsurancePlan>> {
    return request.get('/payroll/social-insurance/plans');
  },

  createInsurancePlan(params: CreateInsurancePlanParams): Promise<DetailResult<SocialInsurancePlan>> {
    return request.post('/payroll/social-insurance/plans', params);
  },

  updateInsurancePlan(id: number, params: Partial<CreateInsurancePlanParams> & { status?: string }): Promise<DetailResult<SocialInsurancePlan>> {
    return request.put(`/payroll/social-insurance/plans/${id}`, params);
  },

  previewInsuranceAmounts(planId: number, baseAmount: number): Promise<DetailResult<InsurancePreview>> {
    return request.post('/payroll/social-insurance/preview', { planId, baseAmount });
  },

  getInsuranceEnrollments(params: { month?: string; status?: string } = {}): Promise<ListResult<SocialInsuranceEnrollment>> {
    return request.get('/payroll/social-insurance/enrollments', { params });
  },

  createInsuranceEnrollment(params: SaveEnrollmentParams): Promise<DetailResult<SocialInsuranceEnrollment>> {
    return request.post('/payroll/social-insurance/enrollments', params);
  },

  updateInsuranceEnrollment(id: number, params: UpdateEnrollmentParams): Promise<DetailResult<SocialInsuranceEnrollment>> {
    return request.put(`/payroll/social-insurance/enrollments/${id}`, params);
  },
};

// ===== 参保管理（社保公积金）：方案 + 员工参保登记 =====

/** 各险种比例/金额（百分比或元，按上下文）：{ pension:{company,personal}, ... } */
export type InsuranceAmounts = Record<string, { company?: number; personal?: number }>;

export interface SocialInsurancePlan {
  id: number;
  code: string;
  name: string;
  city: string;
  rates: InsuranceAmounts;
  baseMin: string | number;
  baseMax: string | number;
  status: 'active' | 'disabled';
  description?: string | null;
}

export interface SocialInsuranceEnrollment {
  id: number;
  employeeId: number;
  planId: number;
  baseAmount: string | number;
  startMonth: string;
  month: string | null;
  paymentMethod: 'self' | 'agency';
  status: 'pending' | 'insured' | 'stopping' | 'stopped';
  amounts?: (InsuranceAmounts & { personalTotal?: number }) | null;
  remark?: string | null;
  employee?: { id: number; employeeNo: string; name: string; department?: { id: number; name: string } | null };
  plan?: { id: number; code: string; name: string; city: string };
}

export interface InsurancePreview {
  amounts: InsuranceAmounts;
  personalTotal: number;
  effectiveBase: number;
}

export interface CreateInsurancePlanParams {
  code: string;
  name: string;
  city: string;
  rates: InsuranceAmounts;
  baseMin: number;
  baseMax: number;
  description?: string;
}

export interface SaveEnrollmentParams {
  employeeId: number;
  planId: number;
  baseAmount: number;
  startMonth: string;
  month?: string;
  paymentMethod?: 'self' | 'agency';
  status?: SocialInsuranceEnrollment['status'];
  remark?: string;
}

export interface UpdateEnrollmentParams {
  baseAmount?: number;
  status?: SocialInsuranceEnrollment['status'];
  paymentMethod?: 'self' | 'agency';
  remark?: string;
}

export const INSURANCE_ITEM_LABELS: Record<string, string> = {
  pension: '养老保险',
  medical: '医疗保险',
  unemployment: '失业保险',
  injury: '工伤保险',
  maternity: '生育保险',
  housing_fund: '住房公积金',
};
