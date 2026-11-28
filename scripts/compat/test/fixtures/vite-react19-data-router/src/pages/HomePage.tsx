import { Link } from "react-router";
import { Icon } from "../ui/Icon";

const FEATURES = [
  { id: "fast", title: "Fast", text: "Every project on one screen." },
  { id: "clear", title: "Clear", text: "Tasks, owners and status in plain words." },
];

export function HomePage() {
  return (
    <div className="home flex flex-col gap-8">
      <section className="hero" aria-label="Introduction">
        <h1 className="hero-title text-4xl font-bold">Studio projects</h1>
        <p className="lede mt-2 text-lg text-slate-600">Three projects on one screen.</p>
        <Link className="cta mt-4 inline-block rounded bg-slate-900 px-4 py-2 text-white" to="/app">
          See the projects
        </Link>
      </section>
      <ul className="features grid grid-cols-2 gap-4">
        {FEATURES.map((feature) => (
          <li key={feature.id} className="feature rounded border border-slate-200 p-4">
            <Icon name="spark" label={feature.title} />
            <h2 className="feature-title font-semibold">{feature.title}</h2>
            <p className="feature-text text-slate-600">{feature.text}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
