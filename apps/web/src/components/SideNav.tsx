import { LocaleToggle } from "../lib/i18n/LocaleToggle";
import { NavIcon } from "./icons";

export const NAV_ITEMS = [
  { id: "apparel", label: "衣服评估" },
  { id: "footwear", label: "鞋子评估" },
  { id: "hair", label: "发型评估" },
  { id: "outfit", label: "综合搭配" },
  { id: "saved", label: "保存配置" },
] as const;

export type RouteId =
  | (typeof NAV_ITEMS)[number]["id"]
  | "studio"
  | "studio-b"
  | "profile"
  | "settings";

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
            <NavIcon name={item.id} />
            <span>{item.label}</span>
          </a>
        ))}
        <a
          href="#/studio"
          className={route === "studio" ? "active" : undefined}
          aria-current={route === "studio" ? "page" : undefined}
        >
          <NavIcon name="studio" />
          <span>试衣间 Studio</span>
        </a>
      </nav>
      <div className="side-meta">
        <div style={{ padding: "0 10px" }}>
          <LocaleToggle theme="classic" />
        </div>
        <a
          href="#/settings"
          className={route === "settings" ? "active" : undefined}
          aria-current={route === "settings" ? "page" : undefined}
        >
          <NavIcon name="settings" />
          <span>设置</span>
        </a>
        <a
          href="#/profile"
          className={route === "profile" ? "active" : undefined}
          aria-current={route === "profile" ? "page" : undefined}
        >
          <NavIcon name="profile" />
          <span>个人中心</span>
        </a>
      </div>
    </aside>
  );
}
