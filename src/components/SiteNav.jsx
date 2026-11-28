const NAV_ITEMS = [
  {
    key: 'library',
    label: '题库',
    href: '#/',
    icon: (
      <>
        <path d="M5 5.5A3.5 3.5 0 0 1 8.5 2H19v17H8.5A3.5 3.5 0 0 0 5 22.5v-17Z" />
        <path d="M5 19.5A2.5 2.5 0 0 1 7.5 17H19" />
      </>
    ),
  },
  {
    key: 'profile',
    label: '档案',
    href: '#/profile',
    icon: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4.5 21a7.5 7.5 0 0 1 15 0" />
      </>
    ),
  },
  {
    key: 'settings',
    label: '设置',
    href: '#/settings',
    icon: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.6v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z" />
      </>
    ),
  },
]

export default function SiteNav({ active = 'library' }) {
  return (
    <nav className="site-nav" aria-label="主导航">
      <div className="site-nav-links">
        {NAV_ITEMS.map((item) => (
          <a
            key={item.key}
            href={item.href}
            className={active === item.key ? 'is-active' : ''}
            aria-current={active === item.key ? 'page' : undefined}
          >
            <svg
              className="site-nav-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {item.icon}
            </svg>
            <span>{item.label}</span>
          </a>
        ))}
      </div>
    </nav>
  )
}
