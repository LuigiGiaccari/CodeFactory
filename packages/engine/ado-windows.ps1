$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Net.Http
$inputData = [Console]::In.ReadToEnd() | ConvertFrom-Json
$handler = [Net.Http.HttpClientHandler]::new()
$handler.UseDefaultCredentials = $true
$handler.AllowAutoRedirect = $false
$client = [Net.Http.HttpClient]::new($handler)
try {
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($inputData.method), [uri]$inputData.url)
    $request.Headers.Accept.ParseAdd($inputData.accept)
    if ($null -ne $inputData.body) {
        $request.Content = [Net.Http.ByteArrayContent]::new([Convert]::FromBase64String($inputData.body))
        $request.Content.Headers.ContentType = [Net.Http.Headers.MediaTypeHeaderValue]::Parse($inputData.type)
    }
    $response = $client.SendAsync($request, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    $outputData = @{ status = [int]$response.StatusCode }
    if ($response.IsSuccessStatusCode) {
        $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
        $buffer = [byte[]]::new(32768)
        $result = [IO.MemoryStream]::new()
        while (($count = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            if ($result.Length + $count -gt $inputData.limit) { throw 'Response exceeds size limit.' }
            $result.Write($buffer, 0, $count)
        }
        $outputData.data = [Convert]::ToBase64String($result.ToArray())
        if ($response.Headers.Contains('x-ms-continuationtoken')) {
            $outputData.cursor = @($response.Headers.GetValues('x-ms-continuationtoken'))[0]
        }
    }
    [Console]::Write(($outputData | ConvertTo-Json -Compress))
} finally {
    $client.Dispose()
}
