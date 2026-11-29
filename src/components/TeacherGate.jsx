import React from "react";
import AdminGate from "./AdminGate";
import { useApp } from "../App";
import { isTeacher } from "../lib/roles";

/**
 * 导入页对教师账号直接放行；其他账号继续使用原管理员口令门。
 * 学生即使切到教师视图也不会因为视图状态获得权限。
 */
export default function TeacherGate({ children }) {
  const { user } = useApp();

  if (isTeacher(user)) return children;

  return <AdminGate>{children}</AdminGate>;
}
