import { strings } from "@/lib/strings";

export default function Page() {
  return (
    <main className="container mx-auto p-4">
      <h1 className="text-2xl font-bold">{strings.app.title}</h1>
      <p>{strings.app.homeSubtitle}</p>
    </main>
  );
}
