/**
 * 直接导航。手机端捕获整页快照会阻塞首击和绘制。
 */
export function navWithTransition(nav, to) {
  nav(to);
}
