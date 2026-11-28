export interface Project {
  id: string;
  name: string;
  owner: string;
  status: "active" | "paused";
  tasks: string[];
}

export const projects: Project[] = [
  { id: "harbor", name: "Harbor redesign", owner: "Mina Okafor", status: "active", tasks: ["Audit the navigation", "Draft the new home page"] },
  { id: "ledger", name: "Ledger export", owner: "Theo Marsh", status: "paused", tasks: ["Map the CSV columns"] },
  { id: "atlas", name: "Atlas onboarding", owner: "Priya Raman", status: "active", tasks: [] },
];
