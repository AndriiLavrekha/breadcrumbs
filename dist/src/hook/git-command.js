// A small shell-aware reader for the commit guard. It splits a Bash command into segments at unquoted
// separators and reads each `git commit` / `git add` for what it would stage. It is not a shell parser:
// Git resolves pathspecs in the effective working directory. Shell variables and aliases are not expanded here.
const SEPARATORS = new Set([";", "&", "|", "\n", "(", ")", "{", "}", "`"]);
const WRAPPERS = new Set(["!", "time", "sudo", "command", "exec", "nohup", "env", "if", "then", "do", "else", "elif", "while", "until"]);
const OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const LONG_COMMIT_OPTIONS_WITH_VALUE = new Set([
    "--message", "--file", "--reuse-message", "--reedit-message", "--author", "--date", "--template", "--fixup", "--squash", "--cleanup"
]);
// Short commit options whose value is the rest of the token, or the next token when the option ends the group.
const SHORT_COMMIT_VALUE_OPTIONS = "mFCct";
function isUnquotedEscapeTarget(char) {
    return /\s/.test(char) || char === "'" || char === "\"" || char === "\\" ||
        SEPARATORS.has(char) || char === "$" || char === "*" || char === "?";
}
function splitSegments(command) {
    const segments = [];
    let tokens = [];
    let token = "";
    let inToken = false;
    let quote = null;
    const endToken = () => {
        if (inToken)
            tokens.push(token);
        token = "";
        inToken = false;
    };
    const endSegment = () => {
        endToken();
        if (tokens.length > 0)
            segments.push(tokens);
        tokens = [];
    };
    for (let i = 0; i < command.length; i++) {
        const char = command[i];
        if (quote) {
            if (char === quote)
                quote = null;
            // In Bash double quotes, ordinary backslashes (including Windows
            // directory separators) are literal. Only shell escapes consume them.
            else if (char === "\\" && quote === '"' && /[\\$"`\n]/.test(command[i + 1])) {
                const escaped = command[++i];
                if (escaped !== "\n")
                    token += escaped;
            }
            else
                token += char;
        }
        else if (char === "'" || char === '"') {
            quote = char;
            inToken = true;
        }
        else if (char === "\\" && i + 1 < command.length) {
            const next = command[i + 1];
            if (isUnquotedEscapeTarget(next)) {
                token += next;
                i++;
            }
            else {
                token += char;
            }
            inToken = true;
        }
        else if (SEPARATORS.has(char)) {
            endSegment();
        }
        else if (/\s/.test(char)) {
            endToken();
        }
        else {
            token += char;
            inToken = true;
        }
    }
    endSegment();
    return segments;
}
function isGit(token) {
    return /(^|[\\/])git(\.exe)?$/i.test(token);
}
function readCommit(args, target, adds) {
    const result = { ...target, stagesTracked: false, adds: [...adds] };
    let valueNext = false;
    let positionalOnly = false;
    for (const arg of args) {
        if (valueNext) {
            valueNext = false;
        }
        else if (positionalOnly || !arg.startsWith("-")) {
            result.paths.push(arg);
        }
        else if (arg === "--") {
            positionalOnly = true;
        }
        else if (arg.startsWith("--")) {
            if (arg === "--all")
                result.stagesTracked = true;
            else if (LONG_COMMIT_OPTIONS_WITH_VALUE.has(arg))
                valueNext = true;
        }
        else {
            for (let i = 1; i < arg.length; i++) {
                const flag = arg[i];
                if (flag === "a")
                    result.stagesTracked = true;
                if (flag === "S" || flag === "u")
                    break;
                if (SHORT_COMMIT_VALUE_OPTIONS.includes(flag)) {
                    if (i === arg.length - 1)
                        valueNext = true;
                    break;
                }
            }
        }
    }
    return result;
}
function readAdd(args, target) {
    const result = { ...target, all: false, update: false, force: false };
    let positionalOnly = false;
    for (const arg of args) {
        if (positionalOnly || !arg.startsWith("-")) {
            result.paths.push(arg);
        }
        else if (arg === "--") {
            positionalOnly = true;
        }
        else if (arg.startsWith("--")) {
            if (arg === "--all")
                result.all = true;
            if (arg === "--update")
                result.update = true;
            if (arg === "--force")
                result.force = true;
        }
        else {
            if (arg.includes("A"))
                result.all = true;
            if (arg.includes("u"))
                result.update = true;
            if (arg.includes("f"))
                result.force = true;
        }
    }
    return result;
}
export function analyzeGitCommand(command) {
    const analysis = { commits: [], adds: [] };
    for (const tokens of splitSegments(command)) {
        let index = 0;
        while (index < tokens.length && (WRAPPERS.has(tokens[index]) || /^\w+=/.test(tokens[index])))
            index++;
        if (index >= tokens.length || !isGit(tokens[index]))
            continue;
        index++;
        const directories = [];
        let uncertainTarget = false;
        while (index < tokens.length && tokens[index].startsWith("-")) {
            const option = tokens[index];
            if (option === "-C" && tokens[index + 1])
                directories.push(tokens[index + 1]);
            else if (option.startsWith("-C") && option.length > 2)
                directories.push(option.slice(2));
            else if (/^--(?:git-dir|work-tree)(?:=|$)/.test(option))
                uncertainTarget = true;
            index += OPTIONS_WITH_VALUE.has(tokens[index]) ? 2 : 1;
        }
        const subcommand = tokens[index];
        const args = tokens.slice(index + 1);
        const target = { directories, uncertainTarget, paths: [] };
        if (subcommand === "commit")
            analysis.commits.push(readCommit(args, target, analysis.adds));
        else if (subcommand === "add")
            analysis.adds.push(readAdd(args, target));
    }
    return analysis;
}
