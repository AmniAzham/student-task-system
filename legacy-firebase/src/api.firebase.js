// All task WRITES go through callable Cloud Functions. The browser never writes
// to Firestore directly (Security Rules would reject it anyway).
import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";

const call = (name) => httpsCallable(functions, name, { timeout: 20000 });
const createTaskFn = call("createTask");
const toggleTaskFn = call("toggleTask");
const editTaskFn = call("editTask");
const deleteTaskFn = call("deleteTask");

export const TITLE_MAX = 100;

export function newRequestId() {
  return crypto.randomUUID();
}

// requestId makes "create" idempotent: retrying with the same id never creates
// a duplicate task on the server.
export async function createTask(title, requestId) {
  return (await createTaskFn({ title, requestId })).data;
}
export async function toggleTask(taskId) {
  return (await toggleTaskFn({ taskId })).data;
}
export async function editTask(taskId, title) {
  return (await editTaskFn({ taskId, title })).data;
}
export async function deleteTask(taskId) {
  return (await deleteTaskFn({ taskId })).data;
}

/** Client-side check for instant feedback only; the server re-validates. */
export function checkTitle(title) {
  const t = title.trim();
  if (!t) return "Please enter a task title.";
  if ([...t].length > TITLE_MAX) return `Task title must be ${TITLE_MAX} characters or fewer.`;
  return null;
}
