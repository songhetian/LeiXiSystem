import { redirect } from 'next/navigation';

/** 旧入口兼容：员工标签已并入「组织与岗位」页内 Tab */
export default function Page() {
  redirect('/system/organization?tab=tags');
}
