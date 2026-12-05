export const NAV_ITEMS = [
  { id: "apparel", label: "衣服评估" },
  { id: "footwear", label: "鞋子评估" },
  { id: "hair", label: "发型评估" },
  { id: "outfit", label: "综合搭配" },
  { id: "saved", label: "保存配置" },
] as const;

export type RouteId = (typeof NAV_ITEMS)[number]["id"] | "profile";

export function SideNav({ route }: { route: RouteId }) {
  return (
    <aside className="sidebar">
      <a className="brand" href="#/apparel">
        my-freestyle
      </a>
      <nav className="side-nav" aria-label="功能导航">
        {NAV_ITEMS.map((item) => (
          <a
            key={item.id}
            href={`#/${item.id}`}
            className={route === item.id ? "active" : undefined}
            aria-current={route === item.id ? "page" : undefined}
          >
            {item.label}
          </a>
        ))}
      </nav>
      <div className="side-meta">
        <a
          href="#/profile"
          className={route === "profile" ? "active" : undefined}
          aria-current={route === "profile" ? "page" : undefined}
        >
          个人中心
        </a>
        <span className="side-foot">数据仅保存在本机</span>
      </div>
    </aside>
  );
}
