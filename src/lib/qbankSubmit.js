import * as api from "./api";
import {
  getStudentQbankSettings,
  getSyncDeviceUuid,
  getQbankLastSubmitAttemptId,
  setQbankLastSubmitAttemptId,
  setQbankReportedCount,
  setQbankLastUpdateAt,
} from "./store";

const AUTO_UPLOAD_DATE_KEY = "gaoshu.autoUploadDate";

function markAutoUploadedToday() {
  try {
    localStorage.setItem(AUTO_UPLOAD_DATE_KEY, new Date().toISOString().slice(0, 10));
  } catch (e) {
    /* 隐私模式下无法记日期，不阻塞提交 */
  }
}

/**
 * 把本机做完的题和学生反馈交给老师。
 *
 * 题库页、做题页、工作台三处都调这一个函数：参数拼装、进度记录、失败提示
 * 只写一份，避免三处各写一遍导致行为不一致。
 *
 * 返回 { ok, message, reason, result }，调用方只负责把 message 显示出来，
 * 以及自己的界面刷新；不要在这里跳转页面。
 */
export async function submitToTeacher({ user, token } = {}) {
  if (!user) {
    return { ok: false, reason: "not-logged-in", message: "先登录才能交" };
  }

  const config = getStudentQbankSettings();
  const personal = !config.classCode;
  const address = config.address || api.DEFAULT_SYNC_ADDRESS;

  try {
    const result = await api.submitQbankRecords({
      userId: user.user_id,
      address,
      classCode: personal ? "" : config.classCode,
      secret: personal ? "" : config.secret,
      deviceUuid: getSyncDeviceUuid(),
      nickname: user.nickname,
      studentNo: config.studentNo,
      realName: config.realName,
      personal,
      lastSubmitAttemptId: getQbankLastSubmitAttemptId(),
      token: token || user.token,
      onSubmitted: ({ maxAttemptId, reportCount }) => {
        setQbankLastSubmitAttemptId(maxAttemptId);
        setQbankReportedCount(reportCount);
      },
    });

    const parts = [
      personal
        ? `已交到全站排行榜 · ${result.submittedCount} 条`
        : `已交给老师 · ${result.submittedCount} 条`,
    ];
    if (Number(result.reportCount) > 0) {
      parts.push(`反馈 ${result.reportCount} 条`);
    }
    if (result.update?.ok && Number(result.update.updated) > 0) {
      setQbankLastUpdateAt(result.update.updatedAt);
      parts.push(`题库更新了 ${result.update.updated} 处`);
    }

    markAutoUploadedToday();
    return { ok: true, result, message: parts.join("，") };
  } catch (e) {
    const raw = String(e?.message || "");
    const message =
      raw && raw !== "Failed to fetch" && raw !== "Load failed"
        ? raw
        : "暂时连不上，稍后再试";
    return { ok: false, reason: "failed", message };
  }
}
