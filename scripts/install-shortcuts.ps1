[CmdletBinding()]
param(
    [ValidateSet('Development','Stop','Migrate','Uninstall')] [string]$Mode = 'Development',
    [string]$InstallRoot,
    [string]$Desktop = [Environment]::GetFolderPath('DesktopDirectory'),
    [string]$Programs = [Environment]::GetFolderPath('Programs'),
    [string]$Startup = [Environment]::GetFolderPath('Startup'),
    [switch]$Autostart
)
$ErrorActionPreference = 'Stop'
if ($Mode -eq 'Development') {
    $InstallRoot = Split-Path -Parent $PSScriptRoot
}
if (!$InstallRoot -or ![IO.Path]::IsPathRooted($InstallRoot)) { throw 'An absolute installation path is required.' }
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
$legacyNames = @('ToolPerch', 'AI 桌宠', 'AI桌宠')
$currentName = 'Spectretta'
$target = Join-Path $InstallRoot 'Spectretta.exe'
$ownedTargets = @($target) + @($legacyNames | ForEach-Object { Join-Path $InstallRoot ($_ + '.exe') })
if ($Mode -eq 'Stop') {
    # Match both name and full executable path; other installations can keep running.
    foreach ($process in Get-Process -Name (@($currentName) + $legacyNames) -ErrorAction SilentlyContinue) {
        if ($process.Path -and $ownedTargets -contains $process.Path) {
            try {
                [void]$process.CloseMainWindow()
                if (!$process.WaitForExit(1500)) { $process.Kill(); $process.WaitForExit(5000) | Out-Null }
            } catch {
                if (!$process.HasExited) { throw }
            }
        }
    }
    foreach ($process in Get-Process -Name (@($currentName) + $legacyNames) -ErrorAction SilentlyContinue) {
        if ($ownedTargets -contains $process.Path) { throw 'Exit the running application before continuing.' }
    }
    exit 0
}

$ws = New-Object -ComObject WScript.Shell
$arguments = ''
if ($Mode -eq 'Development') {
    $target = Join-Path $InstallRoot 'node_modules\electron\dist\electron.exe'
    $arguments = '"' + $InstallRoot + '"'
    $ownedTargets = @($target)
}
function Test-OwnedLink($Link) {
    return $ownedTargets -contains $Link.TargetPath -and
        ($Mode -ne 'Development' -or $Link.Arguments -eq $arguments)
}

foreach ($dir in @($Desktop, $Programs, $Startup)) {
    if (!$dir -or !(Test-Path -LiteralPath $dir -PathType Container)) { continue }
    $isStartup = $dir -eq $Startup
    $newPath = Join-Path $dir ($currentName + '.lnk')
    $oldLinks = @(
        foreach ($name in $legacyNames) {
            $linkPath = Join-Path $dir ($name + '.lnk')
            if (!(Test-Path -LiteralPath $linkPath -PathType Leaf)) { continue }
            $link = $ws.CreateShortcut($linkPath)
            if (Test-OwnedLink $link) { $link }
        }
    )
    $hasCurrent = Test-Path -LiteralPath $newPath -PathType Leaf
    if ($hasCurrent -and !(Test-OwnedLink ($ws.CreateShortcut($newPath)))) {
        if ($oldLinks.Count -or $Mode -eq 'Development') { throw "Shortcut belongs to another installation: $newPath" }
        continue
    }
    if ($Mode -eq 'Uninstall') {
        if ($hasCurrent -and $isStartup) { Remove-Item -LiteralPath $newPath }
    } else {
        $create = $Mode -eq 'Development' -and (!$isStartup -or $Autostart)
        if ($isStartup -and $oldLinks.Count) { $create = $true }
        if ($create -or $hasCurrent) {
            $shortcut = $ws.CreateShortcut($newPath)
            if ($oldLinks.Count -and !$hasCurrent) { $shortcut.Arguments = $oldLinks[0].Arguments }
            if ($Mode -eq 'Development') { $shortcut.Arguments = $arguments }
            $shortcut.TargetPath = $target
            $shortcut.WorkingDirectory = $InstallRoot
            $shortcut.Description = 'Spectretta'
            if ($Mode -eq 'Development') { $shortcut.IconLocation = Join-Path $InstallRoot 'assets\app.ico' }
            else { $shortcut.IconLocation = $target + ',0' }
            $shortcut.Save()
        }
    }
    foreach ($old in $oldLinks) { Remove-Item -LiteralPath $old.FullName }
}
