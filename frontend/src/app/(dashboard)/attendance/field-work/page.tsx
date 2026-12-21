import { redirect } from 'next/navigation';

/** 旧入口兼容：外勤申请已并入「我的考勤」页内 Tab */
export default function Page() {
  redirect('/attendance/mine?tab=field-work');
}
