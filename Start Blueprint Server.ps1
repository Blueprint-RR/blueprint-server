# Starts the Blueprint server and a free Cloudflare quick tunnel, and tells the fixed address (a Cloudflare
# Worker, see worker\) where the tunnel is this time. Players use the fixed address, so it never changes
# for them. Closing this window stops the server and the tunnel.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path) # the Blueprint folder; this file is in server\
$server = Join-Path $root 'server'
$gameConfig = Join-Path $root 'game\BepInEx\config\blueprint.patch.cfg'
$fixed = 'https://blueprint.tylerthecreatoralbumarchival.workers.dev'
$kvId = '49c80ee6a1544431ac43e0608f2d48d3'
$cloudflared = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
if (-not (Test-Path $cloudflared)) { $cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source }
if (-not $cloudflared) { Write-Host 'cloudflared is not installed. Run: winget install --id Cloudflare.cloudflared'; Read-Host 'Press Enter to close'; exit 1 }

# a server already running is stopped first, so this window owns it
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'src[\\/]index\.js' } |
	ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force

Write-Host 'Starting the Blueprint server...'
$node = Start-Process -FilePath 'node' -ArgumentList '--disable-warning=ExperimentalWarning', 'src/index.js' -WorkingDirectory $server -NoNewWindow -PassThru

$log = Join-Path $env:TEMP 'blueprint-tunnel.log'
Remove-Item $log -ErrorAction SilentlyContinue
Write-Host 'Starting the tunnel...'
$tunnel = Start-Process -FilePath $cloudflared -ArgumentList 'tunnel', '--url', 'https://localhost:2306', '--no-tls-verify' -RedirectStandardError $log -WindowStyle Hidden -PassThru

$url = $null
for ($i = 0; $i -lt 60 -and -not $url; $i++) {
	Start-Sleep -Seconds 1
	if (Test-Path $log) { $m = Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1; if ($m) { $url = $m.Matches[0].Value } }
}

try {
	if (-not $url) { Write-Host "The tunnel didn't give an address. Its log is at $log"; Read-Host 'Press Enter to close'; exit 1 }
	Write-Host 'Telling the fixed address where the server is now...'
	Push-Location (Join-Path $root 'worker')
	# through cmd so wrangler's own output can't trip PowerShell; tried a few times because the first
	# call right after the tunnel comes up sometimes fails
	$wranglerLog = Join-Path $env:TEMP 'blueprint-wrangler.log'
	$ok = $false
	for ($try = 0; $try -lt 3 -and -not $ok; $try++) {
		if ($try -gt 0) { Start-Sleep -Seconds 3 }
		cmd /c "wrangler kv key put origin $url --namespace-id=$kvId --remote > `"$wranglerLog`" 2>&1"
		$ok = $LASTEXITCODE -eq 0
	}
	Pop-Location
	if (-not $ok) { Write-Host "  wrangler said (full log: $wranglerLog):"; Get-Content $wranglerLog -Tail 5 | ForEach-Object { Write-Host "    $_" } }
	if ($ok) { $address = $fixed } else {
		$address = $url
		Write-Host "  Couldn't update the fixed address (is wrangler logged in?). Using the tunnel link directly." -ForegroundColor Yellow
	}
	if (Test-Path $gameConfig) {
		(Get-Content $gameConfig) -replace '^Url = .*', "Url = $address" | Set-Content $gameConfig -Encoding utf8
	}
	Set-Clipboard -Value $address
	Write-Host ''
	Write-Host "  Blueprint is up at  $address" -ForegroundColor Cyan
	Write-Host "  Admin panel:        $address/admin" -ForegroundColor Cyan
	Write-Host ''
	Write-Host '  Friends set this once as the Url line of game\BepInEx\config\blueprint.patch.cfg.'
	Write-Host '  Close this window to stop the server and the tunnel.'
	Write-Host ''
	Wait-Process -Id $node.Id
} finally {
	foreach ($p in @($tunnel, $node)) { if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }
}
