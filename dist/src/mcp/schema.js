export function isIndexable(project) {
    return project.sensitivity !== "sensitive" && project.indexProgress !== false;
}
