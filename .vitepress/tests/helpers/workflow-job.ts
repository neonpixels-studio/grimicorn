export const PACKAGES_WORKFLOWS =
  "neonpixels-studio/packages/.github/workflows";

// Returns the body of a top-level job in a workflow file, up to the next job,
// or an empty string when the job does not exist.
export function readWorkflowJob(workflow: string, jobName: string) {
  const pattern = new RegExp(
    `^ {2}${jobName}:\\r?\\n([\\s\\S]*?)(?=^ {2}\\S|(?![\\s\\S]))`,
    "m",
  );
  return workflow.match(pattern)?.[1] ?? "";
}
