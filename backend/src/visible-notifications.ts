export function visibleNotificationRows(delivery = false) {
  const filter = delivery ? "NULL::text" : "$6::text";
  const finance = delivery
    ? `SELECT 'finance',n.id,NULL::uuid,'',NULL::date,'',n.occurred_at,false,NULL::date,NULL::integer
       FROM visible_finance_delivery_notices($1) n`
    : `SELECT 'finance',n.id,n.claim_id,'Richiesta di rimborso',NULL::date,n.kind,n.occurred_at,n.is_read,NULL::date,NULL::integer
       FROM visible_finance_notices($1,$7) n WHERE $6::text IS NULL OR $6='finance'`;
  const chat = delivery ? "$6::boolean" : "$8::boolean";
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
          WHERE n.workspace_id=$1 AND (${filter} IS NULL OR ${filter}='notes')`;
}
