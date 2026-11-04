import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

if (process.platform !== 'darwin') throw new Error('Local signing setup requires macOS')
const ciMode = process.argv.includes('--ci')
const directory = join(homedir(), '.config', 'fluxagent', 'signing')
const configuration = join(directory, 'identity.json')
const certificate = join(directory, 'certificate.pem')
mkdirSync(directory, { recursive: true, mode: 0o700 })
chmodSync(directory, 0o700)
const execute = (command, args) => {
  try { return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  catch (error) { throw new Error(`${command} failed: ${String(error.stderr || 'command failed').trim()}`, { cause: error }) }
}
const openssl = join(execute('brew', ['--prefix', 'openssl@3']).trim(), 'bin', 'openssl')
const keychain = execute('/usr/bin/security', ['default-keychain', '-d', 'user']).trim().replace(/^"|"$/g, '')

if (!existsSync(configuration)) {
  const temporary = mkdtempSync(join(tmpdir(), 'fluxagent-signing-'))
  chmodSync(temporary, 0o700)
  try {
    const key = join(temporary, 'key.pem')
    const cert = join(temporary, 'certificate.pem')
    const bundle = join(temporary, 'identity.p12')
    execute(openssl, ['req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-days', '3650',
      '-subj', '/CN=FluxAgent Local Development/O=FluxAgent Local Development',
      '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'keyUsage=critical,digitalSignature',
      '-addext', 'extendedKeyUsage=critical,codeSigning', '-keyout', key, '-out', cert])
    chmodSync(key, 0o600)
    const passphrase = randomBytes(32).toString('hex')
    execFileSync('/usr/bin/openssl', ['pkcs12', '-export', '-inkey', key, '-in', cert, '-out', bundle, '-passout', 'stdin'], {
      input: passphrase + '\n', stdio: ['pipe', 'pipe', 'pipe'],
    })
    chmodSync(bundle, 0o600)
    execute('/usr/bin/security', ['import', bundle, '-k', keychain, '-f', 'pkcs12', '-P', passphrase, '-x', '-T', '/usr/bin/codesign'])
    const der = execFileSync(openssl, ['x509', '-in', cert, '-outform', 'der'])
    const identity = createHash('sha1').update(der).digest('hex').toUpperCase()
    writeFileSync(certificate, readFileSync(cert), { mode: 0o600 })
    writeFileSync(configuration, JSON.stringify({ identity, name: 'FluxAgent Local Development' }, null, 2) + '\n', { mode: 0o600 })
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}
const { identity } = JSON.parse(readFileSync(configuration, 'utf8'))
const identities = () => execute('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning', keychain])
if (!identities().includes(identity)) {
  if (ciMode) {
    // Ephemeral macOS CI runners use passwordless sudo and have no interactive trust dialog.
    execute('/usr/bin/sudo', ['-n', '/usr/bin/security', 'add-trusted-cert', '-d', '-r', 'trustRoot', '-p', 'codeSign', '-k', keychain, certificate])
  } else {
    console.log('macOS may request authentication to trust the local certificate for code signing.')
    execute('/usr/bin/security', ['add-trusted-cert', '-r', 'trustRoot', '-p', 'codeSign', '-k', keychain, certificate])
  }
}
if (!identities().includes(identity)) throw new Error('Local signing identity is not usable; no certificate was regenerated')
console.log('Stable FluxAgent local signing identity is ready.')
