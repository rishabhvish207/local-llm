import { spawn } from 'node:child_process';
import { join } from 'node:path';

export const maximumDocxBytes = 4 * 1024 ** 2;

const extractWordBody = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.IO.Compression
$inputStream = [IO.MemoryStream]::new()
try {
  [Console]::OpenStandardInput().CopyTo($inputStream)
  $inputStream.Position = 0
  $zip = [IO.Compression.ZipArchive]::new($inputStream, [IO.Compression.ZipArchiveMode]::Read, $true)
  try {
    if ($zip.Entries.Count -gt 1024) { exit 3 }
    $parts = @($zip.Entries | Where-Object { $_.FullName -ceq 'word/document.xml' })
    if ($parts.Count -ne 1 -or $parts[0].Length -gt 524288) { exit 3 }
    $settings = [Xml.XmlReaderSettings]::new()
    $settings.DtdProcessing = [Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 524288
    $settings.IgnoreComments = $true
    $settings.CloseInput = $true
    $reader = [Xml.XmlReader]::Create($parts[0].Open(), $settings)
    try {
      $reader.MoveToContent() | Out-Null
      $namespace = $reader.NamespaceURI
      if ($reader.LocalName -ne 'document' -or $namespace -notin 'http://schemas.openxmlformats.org/wordprocessingml/2006/main','http://purl.oclc.org/ooxml/wordprocessingml/main') { exit 3 }
      $text = [Text.StringBuilder]::new()
      $body = -1
      $insideText = $false
      while ($reader.Read()) {
        if ($reader.NodeType -eq [Xml.XmlNodeType]::Element -and $reader.Depth -eq 1 -and $reader.LocalName -eq 'body' -and $reader.NamespaceURI -eq $namespace) {
          $body = $reader.Depth
        } elseif ($body -ge 0 -and $reader.Depth -le $body) {
          break
        } elseif ($body -ge 0 -and $reader.NodeType -in [Xml.XmlNodeType]::Text,[Xml.XmlNodeType]::SignificantWhitespace,[Xml.XmlNodeType]::CDATA -and $insideText) {
          [void]$text.Append($reader.Value)
        } elseif ($body -ge 0 -and $reader.NamespaceURI -eq $namespace) {
          if ($reader.NodeType -eq [Xml.XmlNodeType]::Element) {
            if ($reader.LocalName -eq 't' -and !$reader.IsEmptyElement) { $insideText = $true }
            if ($reader.LocalName -eq 'tab') { [void]$text.Append([char]9) }
            if ($reader.LocalName -in 'br','cr') { [void]$text.Append([char]10) }
          } elseif ($reader.NodeType -eq [Xml.XmlNodeType]::EndElement) {
            if ($reader.LocalName -eq 't') { $insideText = $false }
            if ($reader.LocalName -eq 'p') { [void]$text.Append([char]10) }
          }
        }
        if ($text.Length -gt 8192) { exit 4 }
      }
      [Console]::Write($text.ToString().Trim())
    } finally { $reader.Dispose() }
  } finally { $zip.Dispose() }
} finally { $inputStream.Dispose() }
`;

export function extractDocx(input: Buffer, textLimit: number): Promise<string> {
  const windows = process.env.SystemRoot;
  if (process.platform !== 'win32' || !windows) throw new Error('DOCX text extraction requires Windows.');
  if (input.length < 4 || input.length > maximumDocxBytes || input.readUInt32LE(0) !== 0x04034b50) throw new Error('Choose a readable .docx file no larger than 4 MiB.');
  const executable = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = Buffer.from(extractWordBody, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(8000);
    const child = spawn(executable, ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', script], {
      shell: false, windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const output: Buffer[] = [];
    let size = 0;
    child.stdin.on('error', () => { /* The worker may reject the file before reading it. */ });
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > textLimit) child.kill();
      else output.push(chunk);
    });
    child.once('error', () => reject(new Error(signal.aborted ? 'Reading the DOCX timed out.' : 'Windows could not start the DOCX reader.')));
    child.once('close', (code) => {
      if (code === 4 || size > textLimit) reject(new Error('The DOCX contains more than 8 KiB of text. Attach a shorter excerpt.'));
      else if (code !== 0) reject(new Error('The DOCX body could not be read. Choose an unencrypted Word document with readable text.'));
      else resolve(Buffer.concat(output).toString('utf8'));
    });
    child.stdin.end(input);
  });
}
