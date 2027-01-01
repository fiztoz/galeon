# Check a published release on a fresh Windows machine: install it, open it, remove
# it, then let the version before it update itself. Reads the words on screen through
# UI Automation, as a screen reader would. Expects $env:TAG and $env:FROM (empty: no
# update to test).
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  Write-Error 'Refusing to run: this deletes Galeon and its data. Use the Release check workflow.'
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing

$releases = if ($env:RELEASES) { $env:RELEASES } else { 'https://github.com/fiztoz/galeon/releases/download' }
$version = $env:TAG.Substring(1)
$shots = (New-Item -ItemType Directory -Force screenshots).FullName
$settings = "$env:APPDATA\com.fizto.galeon\app_settings.json"
$started = Get-Date
$script:failed = 0

function Summary($line) {
  if ($env:GITHUB_STEP_SUMMARY) { Add-Content -Encoding utf8 $env:GITHUB_STEP_SUMMARY $line }
}
function Report($result, $label) { Write-Host "$result  $label"; Summary "- $result $label" }
function Heading($text) { Write-Host "`n### $text"; Summary "`n**$text**`n" }
function Check($label, $passed) {
  if ($passed) { Report PASS $label; return }
  Report FAIL $label
  Write-Host "::error::$label"
  $script:failed = 1
}
function Stop-Check($name) { Shot $name; Read-Screen | Write-Host; exit 1 }

# Retry until the block returns something; an app that is still starting throws.
function Within($seconds, [scriptblock]$test) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) {
    try { $found = & $test; if ($found) { return $found } } catch { }
    Start-Sleep -Milliseconds 500
  }
}

function Shot($name) {
  Start-Sleep 3  # The words can be read before the window has drawn them.
  $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  $image = New-Object Drawing.Bitmap $screen.Width, $screen.Height
  $graphics = [Drawing.Graphics]::FromImage($image)
  try { $graphics.CopyFromScreen(0, 0, 0, 0, $image.Size); $image.Save("$shots\$name.png") } catch { }
  $graphics.Dispose()
}

function Window {
  $process = Get-Process galeon -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1
  if ($process) { [Windows.Automation.AutomationElement]::FromHandle($process.MainWindowHandle) }
}
function Read-Screen {
  $window = Window
  if ($window) {
    $window.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition) |
      ForEach-Object { $_.Current.Name } | Where-Object { $_ }
  }
}
function Shows($text) { @(Read-Screen | Where-Object { $_.Contains($text) }).Count -gt 0 }
function Press($label) {
  $named = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $label)
  $button = Within 30 { (Window).FindFirst([Windows.Automation.TreeScope]::Descendants, $named) }
  if (!$button) { Check "There is a '$label' button" $false; return }
  $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}

function Installed {
  Get-ItemProperty HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*, HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\* -ErrorAction SilentlyContinue |
    Where-Object DisplayName -eq 'Galeon'
}
function Program { Join-Path (@(Installed)[0].InstallLocation.Trim('"')) 'galeon.exe' }
function Stop-App {
  Get-Process galeon -ErrorAction SilentlyContinue | Stop-Process -Force
  [void](Within 15 { !(Get-Process galeon -ErrorAction SilentlyContinue) })
}
function Crashes {
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Application Error'; StartTime = $started } -ErrorAction SilentlyContinue |
    Where-Object Message -match 'galeon'
}

# Download a public installer, compare its checksum and run it silently.
function Install($tag) {
  $file = "Galeon_$($tag.Substring(1))_x64-setup.exe"
  $ProgressPreference = 'SilentlyContinue'
  Invoke-WebRequest -UseBasicParsing "$releases/$tag/$file" -OutFile $file
  Invoke-WebRequest -UseBasicParsing "$releases/$tag/SHA256SUMS" -OutFile sums.txt
  # The list names files as "./name", or "*./name" for the installer.
  $line = Get-Content sums.txt | Where-Object { ($_ -split '\s+')[1] -replace '^\*?\./' -eq $file }
  $matched = $line -and ($line -split '\s+')[0] -eq (Get-FileHash $file).Hash
  Check "The $($tag.Substring(1)) installer matches its checksum" $matched
  if (!$matched) { exit 1 }
  Start-Process ".\$file" -ArgumentList '/S' -Wait
  Check "Version $($tag.Substring(1)) is installed" (@(Installed).Count -eq 1 -and @(Installed)[0].DisplayVersion -eq $tag.Substring(1))
}

Write-Host (Get-CimInstance Win32_OperatingSystem).Caption
(New-Object -ComObject Shell.Application).MinimizeAll()  # GitHub's console covers the screen
Heading 'New install on Windows'
Check 'This machine has never had Galeon' (@(Installed).Count -eq 0 -and !(Test-Path (Split-Path $settings)))
Install $env:TAG
Start-Process (Program)
Check 'The welcome screen appears' (Within 90 { Shows 'Welcome to Galeon' })
Shot 1-welcome
$published = (Get-FileHash (Program)).Hash
Stop-App
$folder = Split-Path (Program)
Start-Process "$folder\uninstall.exe" -ArgumentList '/S' -Wait
Check 'It uninstalls' (Within 60 { @(Installed).Count -eq 0 -and !(Test-Path "$folder\galeon.exe") })
Check 'Nothing crashed' (@(Crashes).Count -eq 0)

if (!$env:FROM) {
  Report SKIP 'No older version can update itself to this one'
  exit $script:failed
}

$from = $env:FROM.Substring(1)
Heading "In-app update on Windows, from $from"
foreach ($data in $env:APPDATA, $env:LOCALAPPDATA) { Remove-Item -Recurse -Force "$data\com.fizto.galeon" -ErrorAction SilentlyContinue }
Install $env:FROM
# A used copy: past the welcome screen, so it looks for updates when it opens.
[void](New-Item -ItemType Directory -Force (Split-Path $settings))
Set-Content -Encoding ascii $settings '{"onboardingComplete":true,"theme":"dark","createdAtMs":1,"updatedAtMs":1}'
Start-Process (Program)
$offered = Within 90 { Shows "Galeon $version is available." }
Check "It offers $version by itself" $offered
if (!$offered) { Stop-Check 2-offer }
Shot 2-offer
$before = (Get-Process galeon | Select-Object -First 1).Id
Press 'Update'
# Ends as soon as the download is ready or refused.
[void](Within 240 { (Shows 'Restart now') -or (Shows 'Try again') })
$ready = Shows 'Restart now'
Check 'The update downloads and passes its signature check' $ready
if (!$ready) { Stop-Check 3-ready }
Shot 3-ready
Check 'Nothing changes before the restart' (@(Installed)[0].DisplayVersion -eq $from)
Press 'Restart now'
Check "Version $version is installed" (Within 120 { @(Installed)[0].DisplayVersion -eq $version })
Check 'It restarts by itself' (Within 90 { Get-Process galeon -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $before -and $_.MainWindowHandle -ne 0 } })
Check 'There is one installed copy' (@(Installed).Count -eq 1)
Check 'It is the same program as in the published installer' ((Get-FileHash (Program)).Hash -eq $published)
Start-Sleep 10
Shot 4-updated
Check 'The new version stays open and offers nothing else' ((Shows 'Settings') -and !(Shows 'Welcome to Galeon') -and !(Shows 'is available.'))
Check 'Settings survived the update' ((Get-Content -Raw $settings | ConvertFrom-Json).onboardingComplete)
Check 'Nothing crashed' (@(Crashes).Count -eq 0)
exit $script:failed
