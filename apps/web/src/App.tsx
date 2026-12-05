import { useEffect, useState } from "react";
import { FitSection } from "./features/fit/FitSection";
import { HistorySection } from "./features/history/HistorySection";
import { ProfileSection } from "./features/profile/ProfileSection";

const ROUTES = [
  { id: "profile", label: "个人数据" },
  { id: "fit", label: "尺码建议" },
  { id: "history", label: "购买与反馈" },
] as const;

type RouteId = (typeof ROUTES)[number]["id"];

function readRoute(): RouteId {
  const current = window.location.hash.replace(/^#\/?/, "");
  const matched = ROUTES.find((route) => route.id === current);
  return matched ? matched.id : "profile";
}

export function App() {
  const [route, setRoute] = useState<RouteId>(readRoute);

  useEffect(() => {
    const onHashChange = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  return (
    <main className="page">
      <header className="header">
        <h1>my-freestyle</h1>
        <p>本地优先的个人风格与选型助手</p>
        <nav className="nav" aria-label="主导航">
          {ROUTES.map((item) => (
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
      </header>

      {route === "profile" && <ProfileSection />}
      {route === "fit" && <FitSection />}
      {route === "history" && <HistorySection />}

      <footer className="footer">数据仅保存在本机</footer>
    </main>
  );
}
