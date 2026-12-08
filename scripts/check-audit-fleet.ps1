# Live Status Dashboard for Northfield Release-Gate Audit Conversations
$headers = @{
  "Content-Type" = "application/json"
  "Connect-Protocol-Version" = "1"
  "x-antigravity-csrf-token" = $env:ANTIGRAVITY_CSRF_TOKEN
}
$resp = Invoke-RestMethod -Method Post -Uri "http://$($env:ANTIGRAVITY_LS_ADDRESS)/product.v1.ConversationService/ListConversations" -Headers $headers -Body '{"pageSize": 25, "tags": ["release-gate-audit"]}'
$resp.conversations | ForEach-Object {
  [PSCustomObject]@{
    ID = $_.id
    Title = if ($_.annotations.title) { $_.annotations.title } else { $_.state.summary }
    State = $_.state.runState
    Updated = $_.state.updateTime
  }
} | Format-Table -AutoSize
