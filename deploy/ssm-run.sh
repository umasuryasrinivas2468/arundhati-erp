# Source me. ssm_run "<shell script>" "<comment>": run it as root on the EC2 box through AWS SSM
# (no SSH), wait for it, print its output, and return non-zero if it failed.
# Needs AWS credentials (GitHub OIDC role arundhati-erp-deploy) and INSTANCE_ID.
ssm_run() {
  local params id st
  # SSM runs commands with sh; hand the script to bash (quoted heredoc: no expansion on the box).
  params="$(CMD="export HOME=/root
exec bash <<'SSM_SCRIPT_EOF'
$1
SSM_SCRIPT_EOF" node -e 'console.log(JSON.stringify({commands: [process.env.CMD], executionTimeout: ["1500"]}))')" || return 1
  id="$(aws ssm send-command --instance-ids "$INSTANCE_ID" --document-name AWS-RunShellScript \
        --comment "${2:-deploy}" --parameters "$params" --query Command.CommandId --output text)" || return 1
  [ -n "$id" ] || return 1
  while :; do
    st="$(aws ssm get-command-invocation --command-id "$id" --instance-id "$INSTANCE_ID" --query Status --output text 2>/dev/null || echo Pending)"
    case "$st" in Pending|InProgress|Delayed) sleep 5 ;; *) break ;; esac
  done
  aws ssm get-command-invocation --command-id "$id" --instance-id "$INSTANCE_ID" --query StandardOutputContent --output text
  aws ssm get-command-invocation --command-id "$id" --instance-id "$INSTANCE_ID" --query StandardErrorContent --output text >&2
  [ "$st" = Success ]
}
