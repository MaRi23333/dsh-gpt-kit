import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { SiwcError } from './http.js'

function transform(data, operation) {
  if (process.platform !== 'win32') {
    throw new SiwcError('CREDENTIAL_STORAGE_UNAVAILABLE', 'ChatGPT plan credentials require Windows protected storage in this build.')
  }
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    `$result = [Security.Cryptography.ProtectedData]::${operation}($data, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($result))',
  ].join('\n')
  return new Promise((resolve, reject) => {
    const child = execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, timeout: 10_000, maxBuffer: 256 * 1024,
    }, (error, stdout) => {
      const result = stdout.trim()
      if (error || !/^[A-Za-z0-9+/]+={0,2}$/.test(result)) {
        reject(new SiwcError('CREDENTIAL_STORAGE_UNAVAILABLE', 'Could not use Windows current-user credential protection.'))
        return
      }
      resolve(Buffer.from(result, 'base64'))
    })
    child.stdin.on('error', () => { /* The child callback reports a failed operation. */ })
    child.stdin.end(data.toString('base64'))
  })
}

export const windowsProtection = {
  seal: data => transform(data, 'Protect'),
  open: data => transform(data, 'Unprotect'),
}
