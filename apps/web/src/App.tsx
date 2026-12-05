import { FitSection } from "./features/fit/FitSection";
import { ProfileSection } from "./features/profile/ProfileSection";

export function App() {
  return (
    <main className="page">
      <header className="header">
        <h1>my-freestyle</h1>
        <p>本地优先的个人风格与选型助手</p>
      </header>

      <ProfileSection />
      <FitSection />

      <footer className="footer">数据仅保存在本机</footer>
    </main>
  );
}
