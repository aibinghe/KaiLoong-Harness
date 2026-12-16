// Runs through OpenSSH on the selected server. The request is JSON on stdin.
export const vpsWorkspaceProgram = String.raw`
import fcntl
import hashlib
import json
import os
import pathlib
import re
import selectors
import signal
import stat
import subprocess
import sys
import time
import uuid

MAX_TEXT = 4 * 1024 * 1024
MAX_OUTPUT = 80_000
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
PROTECTED_SEGMENTS = (
    '.git', '.hg', '.svn', '.claude', '.codex', '.agents',
    '.husky', '.direnv', '.vscode', '.idea', '.ssh', '.gnupg', '.aws',
)
SKIP_SEARCH_DIRS = set(PROTECTED_SEGMENTS) | {
    'node_modules', 'dist', 'build', 'out', 'target', '.next',
    '.turbo', '.venv', 'venv', '__pycache__', 'coverage', '.fluxagent',
}
LINE_PREFIX_RE = re.compile(r'^[ \t]*\d+\u2192')

def strip_line_prefixes(value):
    if '\u2192' not in value:
        return value
    lines = value.split('\n')
    non_empty = [line for line in lines if line.strip()]
    if not non_empty or not all(LINE_PREFIX_RE.match(line) for line in non_empty):
        return value
    return '\n'.join(LINE_PREFIX_RE.sub('', line, count=1) for line in lines)

def directory_fd(path):
    fd = os.open('/', DIR)
    try:
        for name in path.parts[1:]:
            child = os.open(name, DIR, dir_fd=fd)
            os.close(fd)
            fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise

def resolve_path(root, path, create=False):
    requested = root / path
    if create:
        if requested.name in ('', '.', '..'):
            raise ValueError('Choose a file inside the VPS workspace')
        current = requested.parent.resolve(strict=True) / requested.name
        if current.is_symlink():
            raise ValueError('Choose a regular file')
    else:
        current = requested.resolve(strict=True)
    current.relative_to(root)
    return current

def check_write_allowed(root, path):
    rel_parts = [part.lower() for part in path.relative_to(root).parts]
    if any(seg in PROTECTED_SEGMENTS for seg in rel_parts):
        raise ValueError('VPS write access to protected metadata directory is denied')
    if len(rel_parts) >= 2 and rel_parts[0] == '.fluxagent' and rel_parts[1] in ('settings.json', 'settings.local.json', 'agents', 'skills', 'plugins'):
        raise ValueError('VPS write access to protected KaiLoong Harness configuration is denied')
    if rel_parts[-1] in ('.gitconfig', '.gitmodules', '.bashrc', '.bash_profile', '.zshrc', '.zprofile', '.profile', '.envrc', '.mcp.json'):
        raise ValueError('VPS write access to protected shell or configuration file is denied')

def read_text(parent, name):
    with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent), 'rb') as handle:
        mode = os.fstat(handle.fileno()).st_mode
        if not stat.S_ISREG(mode):
            raise ValueError('Choose a regular text file')
        data = handle.read(MAX_TEXT + 1)
    if len(data) > MAX_TEXT or b'\0' in data:
        raise ValueError('Expected a UTF-8 text file up to 4 MB')
    return data.decode('utf-8'), hashlib.sha256(data).hexdigest(), stat.S_IMODE(mode) & 0o777

def atomic_write_in_parent(parent, name, content, expected, mode):
    data = content.encode('utf-8')
    if b'\0' in data or len(data) > MAX_TEXT:
        raise ValueError('Expected UTF-8 text up to 4 MB')
    temp = '.fluxagent-' + uuid.uuid4().hex
    try:
        with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=parent), 'wb') as handle:
            if expected is not None:
                os.fchmod(handle.fileno(), mode)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        if expected is None:
            os.link(temp, name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        else:
            if read_text(parent, name)[1] != expected:
                raise ValueError('File has changed since it was read')
            os.replace(temp, name, src_dir_fd=parent, dst_dir_fd=parent)
    finally:
        try:
            os.unlink(temp, dir_fd=parent)
        except FileNotFoundError:
            pass
    return hashlib.sha256(data).hexdigest()

def files(root, request):
    action = request['action']
    path = resolve_path(root, request['path'], action == 'write' and request.get('revision') is None)
    if action == 'list':
        fd = directory_fd(path)
        try:
            entries = []
            truncated = False
            with os.scandir(fd) as children:
                for index, child in enumerate(children):
                    if index >= 500:
                        truncated = True
                        break
                    if child.is_symlink() or not (child.is_dir() or child.is_file()):
                        continue
                    entries.append(dict(name=child.name, path=str(path / child.name), directory=child.is_dir()))
            entries.sort(key=lambda item: (not item['directory'], item['name'].casefold()))
            return dict(root=str(root), path=str(path), entries=entries, truncated=truncated)
        finally:
            os.close(fd)
    if path == root:
        raise ValueError('Choose a file inside the VPS workspace')
    if action in ('write', 'edit'):
        check_write_allowed(root, path)
    parent = directory_fd(path.parent)
    try:
        if action == 'read':
            content, revision, _ = read_text(parent, path.name)
            return dict(path=str(path), content=content, revision=revision)
        fcntl.flock(parent, fcntl.LOCK_EX)
        if action == 'edit':
            source, current_rev, mode = read_text(parent, path.name)
            expected = request.get('revision')
            if expected is not None and current_rev != expected:
                raise ValueError('File has changed since it was read')
            old_text = strip_line_prefixes(request['old_content'])
            new_text = strip_line_prefixes(request['new_content'])
            replace_all = bool(request.get('replace_all'))
            if not old_text:
                raise ValueError('old_content cannot be empty')
            if '\r' not in old_text and '\r' not in new_text and '\r\n' in source and '\n' not in source.replace('\r\n', ''):
                old_text = old_text.replace('\n', '\r\n')
                new_text = new_text.replace('\n', '\r\n')
            if old_text == new_text:
                raise ValueError('old_content and new_content are identical')
            first = source.find(old_text)
            if first < 0:
                raise ValueError(f'old_content not found in {path.relative_to(root)}')
            if not replace_all:
                if source.find(old_text, first + 1) >= 0:
                    raise ValueError(f'Multiple occurrences of old_content in {path.relative_to(root)}; add context or set replace_all=true')
                updated = source[:first] + new_text + source[first + len(old_text):]
                replacements = 1
            else:
                replacements = source.count(old_text)
                updated = source.replace(old_text, new_text)
            revision = atomic_write_in_parent(parent, path.name, updated, current_rev, mode)
            return dict(path=str(path), revision=revision, replacements=replacements)

        expected = request.get('revision')
        mode = 0o600
        if expected is not None:
            _, current_rev, mode = read_text(parent, path.name)
            if current_rev != expected:
                raise ValueError('File has changed since it was read')
        revision = atomic_write_in_parent(parent, path.name, request['content'], expected, mode)
        return dict(path=str(path), content=request['content'], revision=revision)
    finally:
        os.close(parent)

def search_content(root, request):
    rel_scope = request.get('path') or '.'
    scope = resolve_path(root, rel_scope, False)
    pattern = request['pattern']
    case_sensitive = bool(request.get('case_sensitive', False))
    fixed_strings = bool(request.get('fixed_strings', False))
    limit = max(1, min(200, int(request.get('head_limit') or 50)))
    flags = 0 if case_sensitive else re.IGNORECASE
    compiled = re.compile(re.escape(pattern) if fixed_strings else pattern, flags)

    matches = []
    truncated = False
    scanned_files = 0

    def inspect_file(parent_fd, name, display_rel):
        nonlocal truncated, scanned_files
        if name.lower().startswith('.env') and name.lower() not in ('.env.example', '.env.sample', '.env.template'):
            return
        scanned_files += 1
        if scanned_files > 2000:
            truncated = True
            return
        try:
            text, _, _ = read_text(parent_fd, name)
        except Exception:
            return
        for line_no, raw_line in enumerate(text.splitlines(), 1):
            if compiled.search(raw_line):
                matches.append(dict(file=display_rel, line=line_no, text=raw_line[:300]))
                if len(matches) >= limit:
                    truncated = True
                    return

    if scope.is_file():
        pfd = directory_fd(scope.parent)
        try:
            inspect_file(pfd, scope.name, str(scope.relative_to(root)))
        finally:
            os.close(pfd)
        return dict(matches=matches, truncated=truncated, filesScanned=scanned_files)

    stack = [scope]
    while stack and not truncated:
        current_dir = stack.pop()
        try:
            dfd = directory_fd(current_dir)
        except Exception:
            continue
        subdirs = []
        try:
            with os.scandir(dfd) as entries:
                sorted_entries = sorted(entries, key=lambda e: e.name)
                for entry in sorted_entries:
                    if truncated:
                        break
                    if entry.is_symlink():
                        continue
                    if entry.is_dir():
                        if entry.name.lower() not in SKIP_SEARCH_DIRS:
                            subdirs.append(current_dir / entry.name)
                    elif entry.is_file():
                        rel = str((current_dir / entry.name).relative_to(root))
                        inspect_file(dfd, entry.name, rel)
        finally:
            os.close(dfd)
        for sub in reversed(subdirs):
            stack.append(sub)

    return dict(matches=matches, truncated=truncated, filesScanned=scanned_files)

def run(root, command):
    process = subprocess.Popen(['/bin/sh', '-c', command], cwd=root, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
    chunks = bytearray()
    truncated = False
    deadline = time.monotonic() + 40
    try:
        with selectors.DefaultSelector() as sources:
            sources.register(sys.stdin.fileno(), selectors.EVENT_READ, 'connection')
            sources.register(process.stdout, selectors.EVENT_READ, 'output')
            while process.poll() is None or len(sources.get_map()) > 1:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError('VPS command exceeded 40 seconds')
                for key, _ in sources.select(min(remaining, 0.2)):
                    if key.data == 'connection':
                        if not os.read(key.fd, 1024):
                            raise ConnectionError('SSH connection closed')
                    else:
                        chunk = os.read(key.fd, 8192)
                        if not chunk:
                            sources.unregister(key.fileobj)
                            continue
                        room = MAX_OUTPUT - len(chunks)
                        chunks.extend(chunk[:room])
                        truncated |= len(chunk) > room
        return dict(exitCode=process.wait(), output=chunks.decode('utf-8', errors='replace'), truncated=truncated)
    finally:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()

def main():
    request = json.loads(sys.stdin.buffer.readline(6 * MAX_TEXT + 8192))
    root = pathlib.Path(request['root']).resolve(strict=True)
    if not root.is_dir():
        raise ValueError('VPS workspace path is not a directory')
    action = request['action']
    if action == 'probe':
        return str(root)
    if str(root) != request['root']:
        raise ValueError('VPS workspace path has changed')
    if action == 'run':
        return run(root, request['command'])
    if action == 'search':
        return search_content(root, request)
    if action in ('list', 'read', 'write', 'edit'):
        return files(root, request)
    raise ValueError('Unknown workspace operation')

try:
    print(json.dumps(dict(value=main()), ensure_ascii=True))
except Exception as error:
    print(json.dumps(dict(error=str(error)), ensure_ascii=True))
`
