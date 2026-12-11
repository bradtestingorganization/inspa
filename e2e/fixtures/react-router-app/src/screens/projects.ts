export interface Project {
  id: string;
  name: string;
  owner: string;
}

export const projects: Project[] = [
  { id: "harbour", name: "Harbour survey", owner: "Ana" },
  { id: "orchard", name: "Orchard census", owner: "Bo" },
  { id: "ridge", name: "Ridge trail map", owner: "Cy" },
];
