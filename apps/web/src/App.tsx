import { lazy, Suspense, useEffect, useState } from "react";
import { type RouteId, SideNav } from "./components/SideNav";
import { ApparelPage } from "./features/apparel/ApparelPage";
import { FootwearPage } from "./features/footwear/FootwearPage";
import { HairPage } from "./features/hair/HairPage";
import { OutfitPage } from "./features/outfit/OutfitPage";
import { ProfileSection } from "./features/profile/ProfileSection";
import { SavedPage } from "./features/saved/SavedPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { I18nProvider } from "./lib/i18n";

const StudioPage = lazy(() =>
  import("./features/studio/StudioPage").then(({ StudioPage }) => ({ default: StudioPage })),
);

const ROUTE_IDS: readonly RouteId[] = [
  "apparel",
  "footwear",
  "hair",
  "outfit",
  "saved",
  "studio",
  "studio-b",
  "profile",
  "settings",
];

function readRoute(): RouteId {
  const current = window.location.hash.replace(/^#\/?/, "");
  return ROUTE_IDS.includes(current as RouteId) ? (current as RouteId) : "apparel";
}

export function App() {
  const [route, setRoute] = useState<RouteId>(readRoute);

  useEffect(() => {
    const onHashChange = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const content =
    route === "studio" ? (
      <StudioPage variant="a" />
    ) : route === "studio-b" ? (
      <StudioPage variant="b" />
    ) : (
      <div className="app">
        <SideNav route={route} />
        <main className="content">
          {route === "apparel" && <ApparelPage />}
          {route === "footwear" && <FootwearPage />}
          {route === "hair" && <HairPage />}
          {route === "outfit" && <OutfitPage />}
          {route === "saved" && <SavedPage />}
          {route === "profile" && <ProfileSection />}
          {route === "settings" && <SettingsPage />}
        </main>
      </div>
    );

  return (
    <I18nProvider>
      <Suspense>{content}</Suspense>
    </I18nProvider>
  );
}
