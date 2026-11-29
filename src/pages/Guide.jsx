import React from "react";
import { Link } from "react-router-dom";
import DocSections from "../components/DocSections";

const SECTIONS = [
  {
    title: "一、首页与离线使用",
    items: [
      "首页顶部的「安装到手机」会根据当前环境给出安装方法，安装后可像普通 App 一样从桌面打开。",
      "题库、练习记录和个人档案保存在本机；完成过一次加载后，即使网络中断也可以继续检索和练习。",
      "网络恢复后会自动同步题库和个人数据；右侧出现新题库提示时，可在首页点「检查题库更新」。",
    ],
  },
  {
    title: "二、题库与练习",
    items: [
      "在「题库」按章节、难度、题型和出处筛选；搜索框支持题干关键词、知识点与出处。",
      "点题目可查看详情；登录后完成作答，再按「做对、做错、不会」记录结果和错因。",
      "「开始练习」会按薄弱知识点和当前难度生成题目，也可在题库勾选后生成练习单。",
    ],
  },
  {
    title: "三、AI 讲解",
    items: [
      "先在「设置」填写自己的 API Key、接口地址与模型名，再点「测试连接」。",
      "配置成功后，题目页会出现思路、提示、全讲解和同类题入口。",
      "密钥只保存在本机浏览器，不上传；调用费用由你选择的模型服务账户承担。",
    ],
  },
  {
    title: "四、档案、错题与收藏",
    items: [
      "「我的档案」显示知识点掌握度、难度正确率和近期做题量。",
      "「错题本」按知识点归类，「收藏本」单独保存；两者都可继续筛选并导出。",
      "长期未练的知识点会重新进入推荐，并标注距上次练习的天数。",
    ],
  },
  {
    title: "五、导出与打印",
    items: [
      "在题库勾选题目，或在档案中勾选题，点「导出」选择题目卷、答案卷或两者同时导出。",
      "题目卷保留作答区，答案卷包含答案与分步解析；单次最多导出 100 道，超出请分批。",
      "PDF 导出在手机浏览器中生成，下载位置由浏览器的下载设置决定。",
    ],
  },
  {
    title: "六、账号、同步与教师",
    items: [
      "点右上角「登录 / 注册」填写昵称和密码；昵称长度 2—20 字。",
      "更换设备前请在设置中完成账号同步；忘记密码需由管理员在运营页重置。",
      "教师账号由管理员创建。教师可创建班级、查看班级统计、导入或发布本班题库。",
      "管理员入口位于页脚，只能使用本机部署时生成的入口口令进入。",
    ],
  },
  {
    title: "七、常见问题",
    items: [
      "页面显示旧版本：关闭并从桌面重新打开，或在更新提示出现时点「更新」。",
      "微信或 QQ 里发现无法安装：点右上角 ··· → 在浏览器打开，再点「安装到手机」。",
      "题目答案与教材不一致：以教材和考试官方公布的答案为准，并可在题目详情提交问题反馈。",
    ],
  },
];

function InstallSteps() {
  const currentUrl = typeof window === "undefined" ? "" : window.location.href;

  return (
    <section className="guide-install-panel" aria-labelledby="guide-install-title">
      <div className="guide-install-heading">
        <span>安装到手机</span>
        <h2 id="guide-install-title">分环境安装方法</h2>
        <p>安装后可从桌面直接打开，并保留离线题库。</p>
      </div>

      <div className="guide-install-grid">
        <article className="guide-install-method">
          <div className="guide-install-method-head">
            <span className="guide-install-badge" aria-hidden="true">A</span>
            <div>
              <h3>安卓 Chrome / Edge</h3>
              <p>系统浏览器支持一键安装</p>
            </div>
          </div>
          <ol>
            <li>用 Chrome 或 Edge 打开本页。</li>
            <li>点首页顶部「安装到手机」。</li>
            <li>在系统弹窗中点「安装」；若未弹窗，点右上角 ⋮ →「安装应用」。</li>
          </ol>
        </article>

        <article className="guide-install-method">
          <div className="guide-install-method-head">
            <span className="guide-install-badge" aria-hidden="true">i</span>
            <div>
              <h3>iPhone Safari</h3>
              <p>通过分享菜单添加到主屏幕</p>
            </div>
          </div>
          <ol>
            <li>用 Safari 打开本页，点底部「分享」图标。</li>
            <li>在菜单中选「添加到主屏幕」。</li>
            <li>点右上角「添加」，再从桌面打开。</li>
          </ol>
        </article>

        <article className="guide-install-method is-wide">
          <div className="guide-install-method-head">
            <span className="guide-install-badge" aria-hidden="true">···</span>
            <div>
              <h3>微信 / QQ 内置浏览器</h3>
              <p>内置浏览器不能直接安装，需要先换到系统浏览器</p>
            </div>
          </div>
          <ol>
            <li>点右上角 ···，选择「在浏览器打开」。</li>
            <li>在系统浏览器中点「安装到手机」，按上面的安卓或 iPhone 步骤继续。</li>
            <li>若无法打开，可复制下方网址，粘贴到 Chrome、Edge 或 Safari。</li>
          </ol>
          <code className="guide-install-url">{currentUrl}</code>
          <p className="guide-install-note">部分 UC、夸克、百度或 QQ 浏览器可能不支持 PWA 安装，请优先使用系统 Chrome、Edge 或 Safari。</p>
        </article>
      </div>
    </section>
  );
}

export default function Guide() {
  return (
    <div className="container-narrow guide-page">
      <div className="label">使用说明</div>
      <h1 className="h1">使用说明</h1>
      <p className="lead">
        先看安装步骤，再按题库、练习、AI 和导出的顺序使用。
      </p>

      <InstallSteps />

      <div className="rule" />
      <DocSections sections={SECTIONS} />
      <div className="rule" />

      <p className="sm muted">
        条款说明见
        <Link to="/about">免责声明</Link>。
        题库导入、账号密码和班级管理请联系部署本程序的老师或管理员。
      </p>
    </div>
  );
}
