/**
 * The notices of a person ($2) in a workspace ($1). The inbox also passes the
 * parameters with a source to keep and with the session, which finance needs.
 */
export function visibleNotificationRows(
  chatParameter: string,
  inbox?: { source: string; session: string },
) {
  const filter = inbox ? inbox.source + "::text" : "NULL::text";
  const finance = !inbox
    ? `SELECT 'finance',n.id,NULL::uuid,'',NULL::date,'',n.occurred_at,false,NULL::date,NULL::integer
       FROM visible_finance_delivery_notices($1) n`
    : `SELECT 'finance',n.id,n.claim_id,'Richiesta di rimborso',NULL::date,n.kind,n.occurred_at,n.is_read,NULL::date,NULL::integer
       FROM visible_finance_notices($1,${inbox.session}) n WHERE ${filter} IS NULL OR ${filter}='finance'`;
  const chat = chatParameter + "::boolean";
  return `SELECT 'calendar'::text AS source,n.id,n.event_id AS resource_id,e.title,e.event_day,
            CASE WHEN n.revision=e.invited_revision THEN 'invitation' ELSE n.kind END AS kind,
            n.occurred_at,n.revision<=e.read_revision AS is_read,NULL::date AS due,NULL::integer AS message_sequence
          FROM calendar_notices n JOIN calendar_entries e ON e.workspace_id=n.workspace_id AND e.id=n.event_id
          WHERE n.workspace_id=$1
          UNION ALL
          SELECT 'assignment',n.notice_id,n.task_id,n.title,NULL::date,'assigned',n.occurred_at,
            r.notice_id IS NOT NULL,NULL::date,NULL::integer
          FROM visible_assignment_notices n
          LEFT JOIN assignment_notice_reads r ON r.workspace_id=n.workspace_id AND r.notice_id=n.notice_id AND r.user_id=$2
          WHERE n.workspace_id=$1
          UNION ALL
          SELECT 'deadline',n.notice_id,n.task_id,n.title,NULL::date,n.kind,n.occurred_at,r.notice_id IS NOT NULL,n.due,NULL::integer
          FROM visible_task_deadline_notices n
          LEFT JOIN task_deadline_reads r ON r.workspace_id=n.workspace_id AND r.notice_id=n.notice_id
            AND r.task_id=n.task_id AND r.user_id=$2
          WHERE n.workspace_id=$1
          UNION ALL
          ${finance}
          UNION ALL
          SELECT 'storage',n.id,$1,'Spazio del workspace',NULL::date,n.kind,n.occurred_at,n.is_read,NULL::date,NULL::integer
          FROM visible_storage_quota_notices($1) n WHERE ${filter} IS NULL OR ${filter}='storage'
          UNION ALL
          SELECT 'chat',n.id,n.thread_id,n.title,NULL::date,n.kind,n.occurred_at,n.is_read,NULL::date,n.message_sequence
          FROM visible_workspace_chat_notices($1) n WHERE ${chat} AND (${filter} IS NULL OR ${filter}='chat')
          UNION ALL
          SELECT 'notes',n.id,n.page_id,p.title,NULL::date,'note_mention',n.occurred_at,n.read_at IS NOT NULL,NULL::date,NULL::integer
          FROM note_comment_mentions n JOIN visible_note_pages p ON (p.workspace_id,p.id)=(n.workspace_id,n.page_id)
          WHERE n.workspace_id=$1 AND (${filter} IS NULL OR ${filter}='notes')
          UNION ALL
          SELECT 'calls',n.id,n.thread_id,n.title,NULL::date,'call_missed',n.occurred_at,n.is_read,NULL::date,NULL::integer
          FROM visible_missed_calls($1) n WHERE ${chat} AND (${filter} IS NULL OR ${filter}='calls')
          UNION ALL
          SELECT 'transfers',n.id,n.transfer_id,i.name,NULL::date,n.kind,n.occurred_at,n.is_read,NULL::date,NULL::integer
          FROM file_transfers t CROSS JOIN LATERAL (
            SELECT t.id,t.id AS transfer_id,t.sender_id AS person,'transfer_received' AS kind,t.sent_at AS occurred_at,
              t.recipient_read_at IS NOT NULL AS is_read WHERE t.recipient_id=$2 AND t.status IN ('sent','accepted','declined')
            UNION ALL
            SELECT t.answer_notice,t.id,t.recipient_id,'transfer_'||t.status,t.answered_at,t.sender_read_at IS NOT NULL
              WHERE t.sender_id=$2 AND t.status IN ('accepted','declined')
          ) n JOIN identities i ON i.id=n.person
          WHERE t.workspace_id=$1 AND (${filter} IS NULL OR ${filter}='transfers')`;
}
