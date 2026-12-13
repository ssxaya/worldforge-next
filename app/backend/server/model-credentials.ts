import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { AppError } from '../core/errors.ts';
import { modelProviderSchema, type ModelCredentials } from './creation-model.ts';

const credentialsSchema = z.object({
  revision: z.number().int().positive(),
  config: z.object({ historyId: z.string().uuid().optional(), effortMode: z.enum(['auto', 'default']).optional(), provider: modelProviderSchema.optional(), baseUrl: z.string(), model: z.string(), apiKey: z.string() }),
});

// Credentials travel over the process pipes. The process arguments contain only fixed code.
const credentialScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class ModelCredentials {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Credential {
       public uint flags, type;
       public string target, comment;
       public System.Runtime.InteropServices.ComTypes.FILETIME modified;
       public uint blobSize;
       public IntPtr blob;
       public uint persist, attributeCount;
       public IntPtr attributes;
       public string alias, username;
    }
    [DllImport("Advapi32.dll", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool ReadCredential(string target, uint type, uint reserved, out IntPtr value);
    [DllImport("Advapi32.dll", EntryPoint="CredWriteW", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool WriteCredential(ref Credential value, uint reserved);
    [DllImport("Advapi32.dll")]
    static extern void CredFree(IntPtr value);

    public static byte[] Read(string target) {
        IntPtr pointer;
        if (!ReadCredential(target, 1, 0, out pointer)) {
            int error = Marshal.GetLastWin32Error();
            if (error == 1168) return null;
            throw new Win32Exception(error);
        }
        try {
            Credential item = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
            byte[] data = new byte[item.blobSize];
            Marshal.Copy(item.blob, data, 0, data.Length);
            return data;
        } finally { CredFree(pointer); }
    }
    public static void Write(string target, byte[] data) {
        GCHandle pin = GCHandle.Alloc(data, GCHandleType.Pinned);
        try {
            Credential item = new Credential { target=target, type=1, blobSize=(uint)data.Length, blob=pin.AddrOfPinnedObject(), persist=2, username="WorldForge" };
            if (!WriteCredential(ref item, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
        } finally { pin.Free(); Array.Clear(data, 0, data.Length); }
    }
}
'@
$command = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($command.write) { [ModelCredentials]::Write($command.target, [Convert]::FromBase64String($command.write)); exit }
$value = [ModelCredentials]::Read($command.target)
if ($null -ne $value) { [Console]::Out.Write([Convert]::ToBase64String($value)) }
`;

export function windowsModelCredentials(dataDir: string): ModelCredentials {
  const directory = path.resolve(dataDir).toLowerCase();
  const target = 'WorldForge/CreationModel/' + createHash('sha256').update(directory).digest('hex');
  const script = Buffer.from(credentialScript, 'utf16le').toString('base64');
  const executable = path.resolve(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  function access(write?: string) {
    const response = spawnSync(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
      input: JSON.stringify({ target, write }), encoding: 'utf8', windowsHide: true, timeout: 10_000, maxBuffer: 12_000,
    });
    if (response.status !== 0 || response.error) throw new AppError('MODEL_CREDENTIALS', '无法访问 Windows 凭据管理器。', 503);
    return response.stdout.trim();
  }
  return {
    load() {
      const encoded = access();
      if (!encoded) return;
      try { return credentialsSchema.parse(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))); }
      catch { throw new AppError('MODEL_CREDENTIALS', '无法读取保存的模型凭据。', 503); }
    },
    save(value) {
      const bytes = Buffer.from(JSON.stringify(value), 'utf8');
      if (bytes.length > 2560) throw new AppError('MODEL_CREDENTIALS', '地址、模型名称和密钥的总长度超出 Windows 凭据容量。', 422);
      access(bytes.toString('base64'));
    },
  };
}
