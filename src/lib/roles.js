export const ROLE = Object.freeze({
  GUEST: "guest",
  STUDENT: "student",
  TEACHER: "teacher",
  ADMIN: "admin",
});

const KNOWN_ROLES = new Set([ROLE.STUDENT, ROLE.TEACHER, ROLE.ADMIN]);

/**
 * The desktop client stores and branches on the role returned by /api/auth/login.
 * Keep the same source of truth here instead of inferring a role from UI state.
 */
export function roleOf(user) {
  const role = String(user?.role || "").trim().toLowerCase();
  return KNOWN_ROLES.has(role) ? role : ROLE.GUEST;
}

export function roleLabel(user) {
  const role = roleOf(user);
  if (role === ROLE.ADMIN) return "管理员";
  if (role === ROLE.TEACHER) return "教师";
  if (role === ROLE.STUDENT) return "学生";
  return "访客";
}

export const isStudent = (user) => roleOf(user) === ROLE.STUDENT;
export const isTeacher = (user) => roleOf(user) === ROLE.TEACHER;
export const isAdmin = (user) => roleOf(user) === ROLE.ADMIN;
