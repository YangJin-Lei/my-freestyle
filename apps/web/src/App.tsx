import { useEffect, useState } from "react";

interface ModuleInfo {
  id: string;
  version: string;
  description?: string;
}

interface PackInfo {
  id: string;
  version: string;
  description?: string;
}

interface CapabilityInfo {
  id: string;
  risk: string;
}

interface SystemInfo {
  modules: ModuleInfo[];
  packs: PackInfo[];
  capabilities: CapabilityInfo[];
}

type State =
  | { status: "loading" }
  | { status: "ready"; data: SystemInfo }
  | { status: "error"; message: string };

export function App() {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;

    fetch("/api/system")
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        return (await response.json()) as SystemInfo;
      })
      .then((data) => {
        if (!cancelled) {
          setState({ status: "ready", data });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : "未知错误",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main className="page">
      <header className="header">
        <h1>my-freestyle</h1>
        <p>本地优先的个人风格与选型助手</p>
      </header>

      {state.status === "loading" && <p className="status">正在读取本地服务…</p>}

      {state.status === "error" && (
        <section className="status">
          <p>本地服务未连接（{state.message}）。</p>
          <p className="hint">运行 pnpm dev:server 启动服务后刷新页面。</p>
        </section>
      )}

      {state.status === "ready" && (
        <>
          <section className="section">
            <h2>模块</h2>
            <ul>
              {state.data.modules.map((module) => (
                <li key={module.id}>
                  <span>{module.id}</span>
                  <span className="meta">
                    {module.description ?? ""} · {module.version}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="section">
            <h2>品类包</h2>
            <ul>
              {state.data.packs.map((pack) => (
                <li key={pack.id}>
                  <span>{pack.id}</span>
                  <span className="meta">
                    {pack.description ?? ""} · {pack.version}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="section">
            <h2>能力</h2>
            <ul>
              {state.data.capabilities.map((capability) => (
                <li key={capability.id}>
                  <span>{capability.id}</span>
                  <span className="meta">{capability.risk}</span>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
