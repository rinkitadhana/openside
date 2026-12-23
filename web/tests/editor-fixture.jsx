import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Link, Route, Routes } from "react-router-dom";
import EditorPage from "@/pages/EditorPage";
import { useEditStore } from "@/components/Editor/editorStore";
import { defaultEditState } from "@editor-shared/types";

const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
window.cut = () => useEditStore.getState().cutRange(1000, 2000);
window.cuts = () => useEditStore.getState().cuts;
window.project = {
  sessionId: "take",
  title: "Test take",
  durationMs: 10000,
  tracks: [
    { id: "track", name: "Host", url: "", durationMs: 10000, offsetMs: 0 },
  ],
  edit: { id: "main", state: defaultEditState(), version: 1 },
  edits: [{ id: "main", name: "Main", kind: "main" }],
  fps: 30,
  maxQuality: 1080,
};

export function AppProviders({ children }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/edit/:sessionId" element={<EditorPage />} />
      <Route path="*" element={<Link to="/edit/take">Open editor</Link>} />
    </Routes>
  );
}
