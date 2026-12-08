[CmdletBinding()]
param(
    [ValidateSet('Install', 'Uninstall')]
    [string]$Mode = 'Install',

    [string]$InstallRoot
)

Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'

function Assert-PlainPath([string]$Path) {
    $cursor = [IO.Path]::GetFullPath($Path)
    while ($cursor) {
        $item = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
        if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Links are not allowed in component paths: $cursor"
        }
        $cursor = [IO.Path]::GetDirectoryName($cursor)
    }
}

function Read-JsonFile([string]$Path) {
    Assert-PlainPath $Path
    ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($Path))
}

function Assert-RelativeFile([string]$Name) {
    if ($Name -notmatch '^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)+$' -or
        $Name -match '\.(?:/|$)') {
        throw "Invalid component file path: $Name"
    }
}

function Get-PayloadPaths([string]$Directory, [string]$Prefix = '') {
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Force) {
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) {
            throw "Links are not allowed in components: $($item.Name)"
        }
        $relative = $Prefix + $item.Name
        if ($item.PSIsContainer) {
            $relative + '/'
            Get-PayloadPaths -Directory $item.FullName -Prefix ($relative + '/')
        } else {
            $relative
        }
    }
}

function Assert-Payload([string]$Directory, $Files) {
    Assert-PlainPath $Directory
    $expected = @{}
    foreach ($file in $Files.PSObject.Properties) {
        Assert-RelativeFile $file.Name
        if ($file.Value -cnotmatch '^[0-9a-f]{64}$' -or $expected.ContainsKey($file.Name)) {
            throw "Invalid trusted component hash or duplicate path: $($file.Name)"
        }
        $expected.Add($file.Name, $true)
        $slash = $file.Name.LastIndexOf('/')
        while ($slash -ge 0) {
            $prefix = $file.Name.Substring(0, $slash)
            $expected[$prefix + '/'] = $true
            $slash = $prefix.LastIndexOf('/')
        }
    }
    if ($expected.Count -eq 0) { throw 'Component has no trusted files.' }

    $actual = @(Get-PayloadPaths -Directory $Directory)
    if ($actual.Count -ne $expected.Count -or @($actual | Where-Object { !$expected.ContainsKey($_) }).Count) {
        throw 'Component contents do not match the installed Spectretta catalog.'
    }
    foreach ($file in $Files.PSObject.Properties) {
        $digest = [Security.Cryptography.SHA256]::Create()
        $stream = [IO.File]::OpenRead((Join-Path $Directory $file.Name))
        try {
            $hash = [BitConverter]::ToString($digest.ComputeHash($stream)).Replace('-', '')
        } finally {
            $stream.Dispose()
            $digest.Dispose()
        }
        if ($hash -ine $file.Value) { throw "Component file has changed: $($file.Name)" }
    }
}

function Find-InstallRoot([string]$ExplicitRoot) {
    if ($ExplicitRoot) {
        if ($ExplicitRoot -notmatch '^[a-zA-Z]:[/\\]') { throw 'InstallRoot must be an absolute local Windows path.' }
        return [IO.Path]::GetFullPath($ExplicitRoot)
    }
    $keyName = 'SOFTWARE\4e8f21a6-32eb-5d8a-a88a-d78b212439d6'
    foreach ($hive in @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryHive]::LocalMachine)) {
        foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
            $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
            try {
                $key = $baseKey.OpenSubKey($keyName)
                if ($key) {
                    try {
                        $installed = $key.GetValue('InstallLocation')
                        if ($installed -is [string] -and $installed -match '^[a-zA-Z]:[/\\]') { return $installed }
                    } finally { $key.Dispose() }
                }
            } finally { $baseKey.Dispose() }
        }
    }
    throw 'Install the Spectretta base application before adding a component.'
}

function Remove-ComponentTree([string]$Directory, [string]$ComponentRoot) {
    $target = [IO.Path]::GetFullPath($Directory)
    $parent = [IO.Path]::GetDirectoryName($target)
    if ($parent -ine [IO.Path]::GetFullPath($ComponentRoot)) { throw 'Invalid component cleanup path.' }
    Assert-PlainPath $target
    # Never traverse a link, including when uninstalling a modified component.
    Get-PayloadPaths -Directory $target | Out-Null
    [IO.Directory]::Delete($target, $true)
}

function Restore-Backup([string]$Destination, [string]$Backup) {
    if (![IO.Directory]::Exists($Destination) -and [IO.Directory]::Exists($Backup)) {
        Assert-PlainPath $Backup
        [IO.Directory]::Move($Backup, $Destination)
    }
}

$manifest = Read-JsonFile (Join-Path $PSScriptRoot 'component.json')
$id = $manifest.id
if ($manifest.schema -ne 1 -or $id -cnotin @('model-api', 'handoff') -or
    $manifest.appVersion -cnotmatch '^\d+\.\d+\.\d+$') {
    throw 'This is not a Spectretta component package.'
}

# Retain the application data path from the original release. Keep the script ASCII for Windows PowerShell 5.1.
$legacyName = 'AI ' + ([char]0x684C) + ([char]0x5BA0)
if (!$env:APPDATA) { throw 'APPDATA is not available.' }
$componentRoot = Join-Path (Join-Path $env:APPDATA $legacyName) 'components'
$destination = Join-Path $componentRoot $id
$backup = Join-Path $componentRoot ('.' + $id + '.backup')
$mutex = [Threading.Mutex]::new($false, ('Local\ToolPerch.Component.' + $id))
$locked = $false
try {
    try { $locked = $mutex.WaitOne([TimeSpan]::FromSeconds(30)) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'Another Spectretta component operation is in progress.' }
    Assert-PlainPath $destination
    Assert-PlainPath $backup

    if ($Mode -eq 'Uninstall') {
        Restore-Backup -Destination $destination -Backup $backup
        foreach ($directory in @($backup, $destination)) {
            if ([IO.Directory]::Exists($directory)) {
                Remove-ComponentTree -Directory $directory -ComponentRoot $componentRoot
            }
        }
        Write-Host "Removed $id. Restart Spectretta. Your settings were kept."
        return
    }

    $basePath = Find-InstallRoot $InstallRoot
    $baseArchive = Join-Path $basePath 'resources\app.asar'
    Assert-PlainPath $baseArchive
    if (![IO.File]::Exists($baseArchive)) { throw 'Spectretta base application files were not found.' }
    $catalog = Read-JsonFile (Join-Path $basePath 'resources\component-catalog.json')
    if ($catalog.schema -ne 1 -or $catalog.appVersion -cne $manifest.appVersion) {
        throw "Install the component that matches Spectretta $($catalog.appVersion)."
    }
    $entry = $catalog.components.PSObject.Properties[$id]
    if (!$entry) { throw "Component is not supported by the installed Spectretta: $id" }
    $files = $entry.Value.files
    $payload = Join-Path $PSScriptRoot 'payload'
    Assert-Payload -Directory $payload -Files $files

    [IO.Directory]::CreateDirectory($componentRoot) | Out-Null
    $stage = Join-Path $componentRoot ('.' + $id + '.stage-' + [guid]::NewGuid().ToString('N'))
    try {
        foreach ($file in $files.PSObject.Properties) {
            $out = Join-Path $stage $file.Name
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out)) | Out-Null
            [IO.File]::Copy((Join-Path $payload $file.Name), $out)
        }
        Assert-Payload -Directory $stage -Files $files
        Restore-Backup -Destination $destination -Backup $backup
        if ([IO.Directory]::Exists($backup)) {
            Remove-ComponentTree -Directory $backup -ComponentRoot $componentRoot
        }
        if ([IO.Directory]::Exists($destination)) {
            Get-PayloadPaths -Directory $destination | Out-Null
            [IO.Directory]::Move($destination, $backup)
        }
        try { [IO.Directory]::Move($stage, $destination) }
        catch {
            Restore-Backup -Destination $destination -Backup $backup
            throw
        }
        if ([IO.Directory]::Exists($backup)) {
            Remove-ComponentTree -Directory $backup -ComponentRoot $componentRoot
        }
    } finally {
        if ([IO.Directory]::Exists($stage)) {
            Remove-ComponentTree -Directory $stage -ComponentRoot $componentRoot
        }
    }

    Write-Host "Installed $id for Spectretta $($catalog.appVersion). Restart Spectretta and enable it in Settings."
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
