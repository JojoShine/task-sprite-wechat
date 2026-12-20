import {
  createReportMailTransportFromEnv,
  describeReportMailConfig,
  SmtpReportMailTransport
} from '../dist/modules/business/task-sprite/task-report-mailer.js'

const summary = describeReportMailConfig(process.env)
console.log(JSON.stringify({ stage: 'config_loaded', config: summary }, null, 2))

const transport = createReportMailTransportFromEnv(process.env)
if (!(transport instanceof SmtpReportMailTransport)) {
  console.log(JSON.stringify({ stage: 'skipped_smtp_verify', transport: transport.kind }, null, 2))
  process.exit(0)
}

const verification = await transport.verifyConnection()
console.log(JSON.stringify({ stage: 'smtp_verified_no_mail_sent', verification }, null, 2))
