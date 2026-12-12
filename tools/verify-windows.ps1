param(
    [Parameter(Mandatory=$true)][string]$PackageDirectory,
    [Parameter(Mandatory=$true)][string]$EvidenceDirectory,
    [switch]$LaunchOnly
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$testDirectory = Join-Path ([IO.Path]::GetTempPath()) ('parallel-qa-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $testDirectory
$null = New-Item -ItemType Directory -Force -Path $EvidenceDirectory
$launcher = $null
$null = Add-Type -AssemblyName System.Net.Http
$httpOptions = [Net.Http.HttpClientHandler]::new()
$httpOptions.UseProxy = $false
$http = [Net.Http.HttpClient]::new($httpOptions)
$http.Timeout = [TimeSpan]::FromSeconds(2)
$sockets = [Collections.Generic.List[Net.WebSockets.ClientWebSocket]]::new()
$script:messageId = 0

function Free-Port {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    try { return $listener.LocalEndpoint.Port }
    finally { $listener.Stop() }
}

function Wait-For($Action, [string]$Name) {
    $end = [DateTime]::UtcNow.AddSeconds(23)
    $lastError = ''
    do {
        try {
            $value = & $Action
            if ($value) { return $value }
        } catch {
            $lastError = $_.Exception.Message
        }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $end)
    throw ('Timed out waiting for ' + $Name + ' ' + $lastError)
}

function Get-LocalJson([string]$Address) {
    return $http.GetStringAsync($Address).GetAwaiter().GetResult() | ConvertFrom-Json
}

function Find-Page([string]$Address, [switch]$Exact) {
    foreach ($entry in (Get-LocalJson ($debugOrigin + '/json/list'))) {
        if ($entry.type -ne 'page') { continue }
        if ($Exact -and $entry.url -eq $Address) { return $entry }
        if (!$Exact -and $entry.url.StartsWith($Address) -and !$entry.url.Contains('window=settings')) { return $entry }
    }
}

function Connect-Cdp($Page) {
    $client = [Net.WebSockets.ClientWebSocket]::new()
    $sockets.Add($client)
    $null = $client.ConnectAsync([Uri]$Page.webSocketDebuggerUrl, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
    return $client
}

function Invoke-Cdp($Socket, [string]$Method, [hashtable]$Arguments = @{}) {
    $script:messageId++
    $id = $script:messageId
    $packet = @{ id=$id; method=$Method; params=$Arguments } | ConvertTo-Json -Compress -Depth 16
    $bytes = [Text.Encoding]::UTF8.GetBytes($packet)
    $cancel = [Threading.CancellationTokenSource]::new(8000)
    try {
        $null = $Socket.SendAsync([ArraySegment[byte]]::new($bytes), 'Text', $true, $cancel.Token).GetAwaiter().GetResult()
        $buffer = [byte[]]::new(65536)
        do {
            $stream = [IO.MemoryStream]::new()
            try {
                do {
                    $chunk = $Socket.ReceiveAsync([ArraySegment[byte]]::new($buffer), $cancel.Token).GetAwaiter().GetResult()
                    if ($chunk.MessageType -eq 'Close') { throw 'WebView2 closed the inspection socket' }
                    $stream.Write($buffer, 0, $chunk.Count)
                } while (!$chunk.EndOfMessage)
                $reply = [Text.Encoding]::UTF8.GetString($stream.ToArray()) | ConvertFrom-Json
            } finally { $stream.Dispose() }
        } while ($reply.id -ne $id)
        if ($reply.error) { throw $reply.error.message }
        return $reply.result
    } finally { $cancel.Dispose() }
}

function Evaluate-Cdp($Socket, [string]$Expression) {
    $outcome = Invoke-Cdp $Socket 'Runtime.evaluate' @{ expression=$Expression; returnByValue=$true; awaitPromise=$true }
    if ($outcome.exceptionDetails) { throw ($outcome.exceptionDetails.text + ' ' + $outcome.exceptionDetails.exception.description) }
    return $outcome.result.value
}

function Press-Cdp($Socket, [string]$Key, [string]$Code, [int]$VirtualCode, [int]$Modifiers = 0) {
    foreach ($kind in @('rawKeyDown', 'keyUp')) {
        $null = Invoke-Cdp $Socket 'Input.dispatchKeyEvent' @{
            type=$kind; key=$Key; code=$Code; windowsVirtualKeyCode=$VirtualCode; modifiers=$Modifiers
        }
    }
}

function Snapshot-Cdp($Socket, [string]$File) {
    $image = Invoke-Cdp $Socket 'Page.captureScreenshot' @{ format='png'; fromSurface=$true }
    [IO.File]::WriteAllBytes((Join-Path $EvidenceDirectory $File), [Convert]::FromBase64String($image.data))
}

try {
    foreach ($file in @('Weave.exe','parallel-core.exe')) {
        Copy-Item (Join-Path $PackageDirectory $file) $testDirectory
    }
    $port = Free-Port
    $debugPort = Free-Port
    if ($port -eq $debugPort) { $debugPort = Free-Port }
    $origin = 'http://127.0.0.1:' + $port
    $debugOrigin = 'http://127.0.0.1:' + $debugPort
    $startupArgs = @(
        '-demo','-port',"$port",'-db',('"' + (Join-Path $testDirectory 'test.db') + '"'),
        '-profile',('"' + (Join-Path $testDirectory 'WebView') + '"')
    )
    if (!$LaunchOnly) { $startupArgs += @('-debug-port', "$debugPort") }
    $launcher = Start-Process -FilePath (Join-Path $testDirectory 'Weave.exe') -ArgumentList $startupArgs `
        -PassThru -RedirectStandardError (Join-Path $testDirectory 'launcher.stderr')
    $null = Wait-For { $launcher.Refresh(); $launcher.MainWindowHandle -ne [IntPtr]::Zero } 'native Windows window'
    try {
        $null = Wait-For { (Get-LocalJson ($origin + '/api/health')).ok } 'Windows workspace service'
    } catch {
        try {
            $failedPage = Get-LocalJson ($debugOrigin + '/json/list') | Where-Object type -eq 'page' | Select-Object -First 1
            if ($failedPage) {
                $failedSocket = Connect-Cdp $failedPage
                $body = Evaluate-Cdp $failedSocket 'document.body?.innerText'
                [IO.File]::WriteAllText((Join-Path $EvidenceDirectory 'windows-startup.txt'), $body)
                Snapshot-Cdp $failedSocket 'windows-startup.png'
            }
        } catch { Write-Warning $_.Exception.Message }
        throw
    }

    $passed = @{
        os = [Environment]::OSVersion.VersionString
        architecture = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
        nativeWindow = $true
        serviceReady = $true
    }
    if ($LaunchOnly) {
        $result = $passed | ConvertTo-Json
        [IO.File]::WriteAllText((Join-Path $EvidenceDirectory 'windows-launch.json'), $result)
        Write-Output $result
        return
    }

    $page = Wait-For { Find-Page ($origin + '/') } 'WebView2 main page'
    $main = Connect-Cdp $page
    $passed.demoTasks = Wait-For { Evaluate-Cdp $main @'
(async () => {
    const key = sessionStorage.getItem('weave.ui-session')?.slice(0, 64)
    if (!key) return null
    const reply = await fetch('/api/workspace', { headers: { 'X-Weave-UI-Session': key } })
    return reply.ok ? (await reply.json()).tasks.length : null
})()
'@
    } 'authenticated workspace'
    if ($passed.demoTasks -ne 12) { throw 'The local Windows demo is incomplete' }
    $null = Wait-For { Evaluate-Cdp $main "document.querySelector('.mind-scroll[data-ready=true]')?.dataset.layout === 'mind'" } 'painted outline'
    Snapshot-Cdp $main 'windows-outline.png'

    Press-Cdp $main ',' 'Comma' 188 2
    $page = Wait-For { Find-Page ($origin + '/?window=settings') -Exact } 'separate Windows settings'
    $settings = Connect-Cdp $page
    $null = Wait-For { Evaluate-Cdp $settings "!!document.querySelector('#settings-tab-canvas')" } 'settings navigation'
    Press-Cdp $main ',' 'Comma' 188 2
    Press-Cdp $main ',' 'Comma' 188 2
    $null = Evaluate-Cdp $settings "document.querySelector('#settings-tab-canvas').click(); true"
    $null = Wait-For { Evaluate-Cdp $settings "!!document.querySelector('#settings-pane-canvas') && getComputedStyle(document.querySelector('#settings-pane-canvas')).opacity === '1'" } 'painted canvas settings'
    Snapshot-Cdp $settings 'windows-settings.png'
    $null = Evaluate-Cdp $settings "(() => { const paper = document.querySelector('#canvas-paper'); paper.value = 'dots'; paper.dispatchEvent(new Event('change', {bubbles:true})); return true })()"
    $null = Wait-For { Evaluate-Cdp $main "document.querySelector('.mind-stage')?.dataset.background === 'dots'" } 'preferences shared across windows'
    $null = Evaluate-Cdp $settings "(() => { const paper = document.querySelector('#canvas-paper'); paper.value = 'plain'; paper.dispatchEvent(new Event('change', {bubbles:true})); return true })()"
    $null = Invoke-Cdp $settings 'Emulation.setEmulatedMedia' @{ features=@(@{name='prefers-reduced-motion';value='no-preference'}) }
    $null = Invoke-Cdp $settings 'Page.bringToFront'
    $null = Evaluate-Cdp $settings "document.querySelector('#settings-tab-motion').click(); true"
    $null = Wait-For { Evaluate-Cdp $settings "!!document.querySelector('[data-motion=expressive] #settings-pane-motion .settings-play')" } 'expressive motion settings'
    $preview = Evaluate-Cdp $settings @'
new Promise(resolve => {
    document.querySelector('#settings-pane-motion .settings-play').click()
    const frames = []
    let begin
    function sample(time) {
        begin ??= time
        const child = document.querySelector('#settings-pane-motion [data-play] .preview-child')
        if (child) {
            const style = getComputedStyle(child)
            frames.push({ ms: Math.round(time - begin), opacity: Number(style.opacity),
                transform: style.transform, animationTime: child.getAnimations()[0]?.currentTime })
        }
        if (time - begin < 1400) requestAnimationFrame(sample)
        else resolve({ frames, duration: child && getComputedStyle(child).animationDuration,
            visible: document.visibilityState, focused: document.hasFocus() })
    }
    requestAnimationFrame(sample)
})
'@
    [IO.File]::WriteAllText((Join-Path $EvidenceDirectory 'windows-motion-frames.json'), ($preview | ConvertTo-Json -Depth 6))
    $motionPassed = [bool]($preview.frames | Where-Object { $_.opacity -gt .05 -and $_.opacity -lt .9 }) -and $preview.frames[-1].opacity -eq 1
    Snapshot-Cdp $settings 'windows-motion.png'

    $null = Evaluate-Cdp $main "document.querySelector('[data-task=""2""]').click(); true"
    $null = Wait-For { Evaluate-Cdp $main "document.activeElement?.dataset.task === '2'" } 'focused card'
    Press-Cdp $main 'd' 'KeyD' 68
    $null = Wait-For { Evaluate-Cdp $main "document.querySelector('[data-task=""2""]')?.dataset.state === 'done' && document.querySelector('[data-task=""3""]')?.dataset.state === 'todo'" } 'completion and dependency unlock'
    $passed.nativeSettings = $true
    $passed.livePreferences = $true
    $passed.motionPreview = $motionPassed
    $passed.completion = $true
    $settingsCount = @(Get-LocalJson ($debugOrigin + '/json/list') | Where-Object { $_.url -eq ($origin + '/?window=settings') }).Count
    if ($settingsCount -ne 1) { throw ('Expected one settings window, got ' + $settingsCount) }
    $passed.reusedSettings = $true
    $result = $passed | ConvertTo-Json
    [IO.File]::WriteAllText((Join-Path $EvidenceDirectory 'windows-results.json'), $result)
    Write-Output $result
    if (!$motionPassed) { throw 'The Windows preview did not render intermediate and final animation frames' }
} finally {
    $http.Dispose()
    foreach ($socket in $sockets) { $socket.Dispose() }
    if ($launcher) {
        for ($i = 0; $i -lt 5 -and !$launcher.HasExited; $i++) {
            $null = $launcher.CloseMainWindow()
            $null = $launcher.WaitForExit(1200)
        }
        if (!$launcher.HasExited) { $launcher.Kill(); $launcher.WaitForExit() }
    }
    $diagnostics = Join-Path $testDirectory 'launcher.stderr'
    if (Test-Path $diagnostics) { Copy-Item $diagnostics (Join-Path $EvidenceDirectory 'windows-launcher.log') }
    Remove-Item -LiteralPath $testDirectory -Recurse -Force -ErrorAction SilentlyContinue
}
