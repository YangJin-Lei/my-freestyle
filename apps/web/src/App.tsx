import { useEffect, useState } from "react";
import { type RouteId, SideNav } from "./components/SideNav";
import { ApparelPage } from "./features/apparel/ApparelPage";
import { FootwearPage } from "./features/footwear/FootwearPage";
import { HairPage } from "./features/hair/HairPage";
import { OutfitPage } from "./features/outfit/OutfitPage";
import { ProfileSection } from "./features/profile/ProfileSection";
import { SavedPage } from "./features/saved/SavedPage";
import { SettingsPage } from "./features/settings/SettingsPage";

const ROUTE_IDS: readonly RouteId[] = [
  "apparel",
  "footwear",
  "hair",
  "outfit",
  "saved",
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

  return (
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
}
