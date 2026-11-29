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

/**
 * 顶栏「学生 / 老师」切换的是「当前视图」，不是账号角色。
 * 账号角色始终来自登录接口返回的 role；视图只能在账号有权进入的范围内切。
 */
export const canEnterTeacherView = (user) => {
  const role = roleOf(user);
  return role === ROLE.TEACHER || role === ROLE.ADMIN;
};

/** 登录后默认落在哪个视图：教师账号进教师视图，其余保持自己的角色视图。 */
export function defaultViewRole(user) {
  const role = roleOf(user);
  if (role === ROLE.TEACHER) return ROLE.TEACHER;
  if (role === ROLE.ADMIN) return ROLE.ADMIN;
  return role;
}

/**
 * 解析持久化的视图偏好。只有教师/管理员能在「学生 / 老师」之间切换；
 * 普通学生即使本机存着 teacher，也只能回到学生视图，不能借偏好越权。
 */
export function resolveViewRole(user, saved) {
  const role = roleOf(user);
  if (role === ROLE.TEACHER || role === ROLE.ADMIN) {
    if (saved === ROLE.STUDENT || saved === ROLE.TEACHER) return saved;
    return defaultViewRole(user);
  }
  return role;
}
