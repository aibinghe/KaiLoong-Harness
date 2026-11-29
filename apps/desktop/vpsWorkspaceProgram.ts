// Runs through OpenSSH on the selected server. The request is JSON on stdin.
export const vpsWorkspaceProgram = String.raw`
import fcntl
import hashlib
import json
import os
import pathlib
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

def read_text(parent, name):
    with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent), 'rb') as handle:
        mode = os.fstat(handle.fileno()).st_mode
        if not stat.S_ISREG(mode):
            raise ValueError('Choose a regular text file')
        data = handle.read(MAX_TEXT + 1)
    if len(data) > MAX_TEXT or b'\0' in data:
        raise ValueError('Expected a UTF-8 text file up to 4 MB')
    return data.decode('utf-8'), hashlib.sha256(data).hexdigest(), stat.S_IMODE(mode) & 0o777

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
    parent = directory_fd(path.parent)
    try:
        if action == 'read':
            content, revision, _ = read_text(parent, path.name)
        else:
            fcntl.flock(parent, fcntl.LOCK_EX)
            content = request['content']
            data = content.encode('utf-8')
            if b'\0' in data or len(data) > MAX_TEXT:
                raise ValueError('Expected UTF-8 text up to 4 MB')
            expected = request.get('revision')
            mode = 0o600
            if expected is not None:
                _, revision, mode = read_text(parent, path.name)
                if revision != expected:
                    raise ValueError('File has changed since it was read')
            temp = '.fluxagent-' + uuid.uuid4().hex
            try:
                with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=parent), 'wb') as handle:
                    if expected is not None:
                        os.fchmod(handle.fileno(), mode)
                    handle.write(data)
                    handle.flush()
                    os.fsync(handle.fileno())
                if expected is None:
                    os.link(temp, path.name, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
                else:
                    if read_text(parent, path.name)[1] != expected:
                        raise ValueError('File has changed since it was read')
                    os.replace(temp, path.name, src_dir_fd=parent, dst_dir_fd=parent)
            finally:
                try:
                    os.unlink(temp, dir_fd=parent)
                except FileNotFoundError:
                    pass
            revision = hashlib.sha256(data).hexdigest()
        return dict(path=str(path), content=content, revision=revision)
    finally:
        os.close(parent)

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
    if action in ('list', 'read', 'write'):
        return files(root, request)
    raise ValueError('Unknown workspace operation')

try:
    print(json.dumps(dict(value=main()), ensure_ascii=True))
except Exception as error:
    print(json.dumps(dict(error=str(error)), ensure_ascii=True))
`
