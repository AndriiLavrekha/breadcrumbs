import { enqueueWrite } from "../../dist/src/fs-util.js";
import { setProjectTrackingState } from "../../dist/src/project-state.js";
import { upsertIndexedProject } from "../../dist/src/mcp/index.js";
import { parseProjectSummary } from "../../dist/src/mcp/markdown.js";

const [homeDir, worker] = process.argv.slice(2);
process.on("message", async ({ action, file, round }) => {
  if (action === "hold") {
    await enqueueWrite(file, () => new Promise(() => process.send("locked")));
  } else {
    const project = worker + round;
    await setProjectTrackingState(project, "opted-out", { homeDir });
    const summary = parseProjectSummary(`---\nproject: ${project}\n---\n`, `${homeDir}/${project}/project-progress/Progress.md`);
    await upsertIndexedProject(summary, { homeDir });
    process.send("done");
  }
});
