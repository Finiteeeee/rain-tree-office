CREATE TABLE rain_tree.customer_merges(
 id uuid PRIMARY KEY,team_id uuid NOT NULL REFERENCES rain_tree.teams(id),master_id uuid NOT NULL,source_id uuid NOT NULL,
 before_state jsonb NOT NULL,after_state jsonb NOT NULL,status text NOT NULL CHECK(status IN('merged','undone')),
 created_by uuid NOT NULL REFERENCES rain_tree.users(id),created_at timestamptz NOT NULL DEFAULT now(),undone_at timestamptz,
 FOREIGN KEY(team_id,master_id)REFERENCES rain_tree.customers(team_id,id),FOREIGN KEY(team_id,source_id)REFERENCES rain_tree.customers(team_id,id)
);
REVOKE ALL ON rain_tree.customer_merges FROM PUBLIC;
CREATE FUNCTION rain_tree.merge_state(team uuid,ids uuid[])RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog,rain_tree AS $body$
 SELECT jsonb_build_object(
 'customers',(SELECT COALESCE(jsonb_agg(to_jsonb(c)ORDER BY id),'[]')FROM rain_tree.customers c WHERE c.team_id=team AND c.id=ANY(ids)),
 'documents',(SELECT COALESCE(jsonb_agg(to_jsonb(d)ORDER BY id),'[]')FROM rain_tree.documents d WHERE d.team_id=team AND d.customer_id=ANY(ids)),
 'participants',(SELECT COALESCE(jsonb_agg(to_jsonb(p)ORDER BY trip_id,customer_id),'[]')FROM rain_tree.trip_participants p WHERE p.team_id=team AND p.customer_id=ANY(ids)),
 'receipts',(SELECT COALESCE(jsonb_agg(to_jsonb(s)ORDER BY report_id,number_hash),'[]')FROM rain_tree.dedup_saved s WHERE s.customer_id=ANY(ids)),
 'manual',(SELECT COALESCE(jsonb_agg(to_jsonb(s)ORDER BY task_id,source_hash),'[]')FROM rain_tree.manual_source_receipts s WHERE s.customer_id=ANY(ids)),
 'trips',(SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'version',t.version,'rosterVersion',t.roster_version)ORDER BY t.id),'[]')FROM rain_tree.trips t WHERE t.team_id=team AND EXISTS(SELECT 1 FROM rain_tree.trip_participants p WHERE p.team_id=team AND p.trip_id=t.id AND p.customer_id=ANY(ids)))
 );
$body$;
REVOKE ALL ON FUNCTION rain_tree.merge_state(uuid,uuid[])FROM PUBLIC;
CREATE FUNCTION rain_tree.merge_state_equal(a jsonb,b jsonb)RETURNS boolean LANGUAGE sql IMMUTABLE AS $body$
 SELECT (a-'customers'-'trips'||jsonb_build_object('customers',(SELECT jsonb_agg(value-'version' ORDER BY value->>'id')FROM jsonb_array_elements(a->'customers'))))=
        (b-'customers'-'trips'||jsonb_build_object('customers',(SELECT jsonb_agg(value-'version' ORDER BY value->>'id')FROM jsonb_array_elements(b->'customers'))));
$body$;
REVOKE ALL ON FUNCTION rain_tree.merge_state_equal(jsonb,jsonb)FROM PUBLIC;
CREATE FUNCTION rain_tree.merge_customer(payload jsonb)RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE actor uuid;team uuid:=(payload->>'teamId')::uuid;master uuid:=(payload->>'masterId')::uuid;source uuid:=(payload->>'sourceId')::uuid;ids uuid[];before_snapshot jsonb;after_snapshot jsonb;m rain_tree.customer_merges%ROWTYPE;master_row rain_tree.customers%ROWTYPE;source_row rain_tree.customers%ROWTYPE;records jsonb;
BEGIN
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
 IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED');END IF;
 PERFORM 1 FROM rain_tree.memberships WHERE team_id=team AND user_id=actor AND status='active' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED');END IF;
 IF payload->>'mode'='resolve' THEN
  RETURN jsonb_build_object('mergedInto',(SELECT cm.master_id FROM rain_tree.customer_merges cm JOIN rain_tree.customers c ON c.id=cm.source_id AND c.team_id=team AND c.status='merged' WHERE cm.team_id=team AND cm.source_id=source AND cm.status='merged' ORDER BY cm.created_at DESC,cm.id DESC LIMIT 1));
 END IF;
 IF payload->>'mode'='list' THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(v)),'[]')INTO records FROM(SELECT id,master_id,source_id,status,created_at,undone_at,
   (SELECT value->>'profile_enc' FROM jsonb_array_elements(before_state->'customers')WHERE value->>'id'=master_id::text)AS master_profile_enc,
   (SELECT value->>'profile_enc' FROM jsonb_array_elements(before_state->'customers')WHERE value->>'id'=source_id::text)AS source_profile_enc
   FROM rain_tree.customer_merges WHERE team_id=team ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET(payload->>'offset')::integer)v;
  RETURN jsonb_build_object('records',records);
 END IF;
 IF payload->>'mode'='undo' THEN
  SELECT * INTO m FROM rain_tree.customer_merges WHERE id=(payload->>'mergeId')::uuid AND team_id=team FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','INVALID_TARGET');END IF;
  IF m.status='undone' THEN RETURN jsonb_build_object('status','already-undone');END IF;
  master:=m.master_id;source:=m.source_id;
 END IF;
 IF master=source THEN RETURN jsonb_build_object('error','INVALID_TARGET');END IF;
 ids:=ARRAY[master,source];
 PERFORM 1 FROM rain_tree.customers WHERE team_id=team AND id=ANY(ids)ORDER BY id FOR UPDATE;
 SELECT * INTO master_row FROM rain_tree.customers WHERE team_id=team AND id=master;
 SELECT * INTO source_row FROM rain_tree.customers WHERE team_id=team AND id=source;
 IF master_row.id IS NULL OR source_row.id IS NULL THEN RETURN jsonb_build_object('error','CUSTOMER_NOT_FOUND');END IF;
 PERFORM 1 FROM rain_tree.trips WHERE team_id=team AND id IN(SELECT trip_id FROM rain_tree.trip_participants WHERE team_id=team AND customer_id=ANY(ids))ORDER BY id FOR UPDATE;
 PERFORM 1 FROM rain_tree.documents WHERE team_id=team AND customer_id=ANY(ids)ORDER BY id FOR UPDATE;
 before_snapshot:=rain_tree.merge_state(team,ids);
 IF payload->>'mode'='merge' THEN
  IF master_row.status<>'active' OR source_row.status<>'active' OR master_row.version<>(payload->>'masterVersion')::integer OR source_row.version<>(payload->>'sourceVersion')::integer THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  UPDATE rain_tree.documents d SET is_primary=false WHERE team_id=team AND customer_id=source AND is_primary AND EXISTS(SELECT 1 FROM rain_tree.documents a WHERE a.team_id=team AND a.customer_id=master AND a.status='valid' AND a.type_code=d.type_code AND a.is_primary);
  UPDATE rain_tree.documents SET customer_id=master WHERE team_id=team AND customer_id=source;
  INSERT INTO rain_tree.trip_participants SELECT team_id,trip_id,master,status,source_task_id,joined_at,now(),removed_at FROM rain_tree.trip_participants WHERE team_id=team AND customer_id=source
   ON CONFLICT(team_id,trip_id,customer_id)DO UPDATE SET status=CASE WHEN rain_tree.trip_participants.status='active' OR EXCLUDED.status='active' THEN 'active' ELSE 'removed' END,joined_at=LEAST(rain_tree.trip_participants.joined_at,EXCLUDED.joined_at),updated_at=now(),removed_at=CASE WHEN rain_tree.trip_participants.status='active' OR EXCLUDED.status='active' THEN NULL ELSE GREATEST(rain_tree.trip_participants.removed_at,EXCLUDED.removed_at)END;
  DELETE FROM rain_tree.trip_participants WHERE team_id=team AND customer_id=source;
  UPDATE rain_tree.dedup_saved SET customer_id=master WHERE customer_id=source;
  UPDATE rain_tree.manual_source_receipts SET customer_id=master WHERE customer_id=source;
  UPDATE rain_tree.customers SET profile_enc=payload->>'profileEnc',version=version+1 WHERE id=master;
  UPDATE rain_tree.customers SET status='merged',version=version+1 WHERE id=source;
  UPDATE rain_tree.trips SET roster_version=roster_version+1 WHERE team_id=team AND id IN(SELECT trip_id FROM rain_tree.trip_participants WHERE team_id=team AND customer_id=master);
  after_snapshot:=rain_tree.merge_state(team,ids);
  INSERT INTO rain_tree.customer_merges VALUES((payload->>'mergeId')::uuid,team,master,source,before_snapshot,after_snapshot,'merged',actor,now(),NULL);
 ELSIF payload->>'mode'='undo' THEN
  IF NOT rain_tree.merge_state_equal(before_snapshot,m.after_state) THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  -- Restore exact original ownership, but keep versions monotonic to prevent stale writes.
  UPDATE rain_tree.documents SET is_primary=false WHERE team_id=team AND customer_id=ANY(ids);
  UPDATE rain_tree.documents d SET customer_id=v.customer_id,status=v.status,is_primary=v.is_primary FROM jsonb_populate_recordset(NULL::rain_tree.documents,m.before_state->'documents')v WHERE d.id=v.id;
  DELETE FROM rain_tree.trip_participants WHERE team_id=team AND customer_id=ANY(ids);
  INSERT INTO rain_tree.trip_participants SELECT * FROM jsonb_populate_recordset(NULL::rain_tree.trip_participants,m.before_state->'participants');
  UPDATE rain_tree.dedup_saved d SET customer_id=v.customer_id FROM jsonb_populate_recordset(NULL::rain_tree.dedup_saved,m.before_state->'receipts')v WHERE d.report_id=v.report_id AND d.number_hash=v.number_hash;
  UPDATE rain_tree.manual_source_receipts d SET customer_id=v.customer_id FROM jsonb_populate_recordset(NULL::rain_tree.manual_source_receipts,m.before_state->'manual')v WHERE d.task_id=v.task_id AND d.source_hash=v.source_hash;
  UPDATE rain_tree.customers c SET profile_enc=v.profile_enc,status=v.status,version=c.version+1 FROM jsonb_populate_recordset(NULL::rain_tree.customers,m.before_state->'customers')v WHERE c.id=v.id;
  UPDATE rain_tree.trips SET roster_version=roster_version+1 WHERE team_id=team AND id IN(SELECT (value->>'id')::uuid FROM jsonb_array_elements(m.before_state->'trips'));
  UPDATE rain_tree.customer_merges SET status='undone',undone_at=now()WHERE id=m.id;
 ELSE RETURN jsonb_build_object('error','INVALID_TARGET');END IF;
 INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id,retention_class)VALUES((payload->>'auditId')::uuid,team,actor,'customer:'||(payload->>'mode'),master,payload->>'auditEnc',(payload->>'requestId')::uuid,'critical');
 RETURN jsonb_build_object('status',payload->>'mode','mergeId',payload->>'mergeId','masterId',master);
END $body$;
REVOKE ALL ON FUNCTION rain_tree.merge_customer(jsonb)FROM PUBLIC;

-- Serialize reused manual receipts with customer merge ownership changes.
CREATE OR REPLACE FUNCTION rain_tree.manual_archive_guarded(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE checked jsonb;result jsonb;previous uuid;c record;actor uuid;
BEGIN
 checked:=rain_tree.review_draft(payload||jsonb_build_object('mode','get'));
 IF checked ? 'error' THEN RETURN checked;END IF;
 IF payload ? 'reviewVersion' AND (payload->>'reviewVersion')::integer<>(checked->>'version')::integer THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash';
 IF payload->>'sourceReceipt' IS NOT NULL THEN
  SELECT customer_id INTO previous FROM rain_tree.manual_source_receipts WHERE task_id=(payload->>'taskId')::uuid AND source_hash=payload->>'sourceReceipt';
  IF FOUND THEN
   PERFORM 1 FROM rain_tree.customers WHERE id=previous AND team_id=(payload->>'teamId')::uuid AND status='active' FOR SHARE;
   IF NOT FOUND THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
   IF COALESCE((payload->>'identityLink')::boolean,false) AND previous<>(payload->>'customerId')::uuid THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
   INSERT INTO rain_tree.dedup_saved(report_id,number_hash,customer_id,outcome)VALUES((payload->>'reportId')::uuid,payload->>'receiptHash',previous,'matched')ON CONFLICT DO NOTHING;
   INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,(payload->>'teamId')::uuid,actor,'customer:manual-source-reuse',previous,payload->>'auditEnc',(payload->>'requestId')::uuid);
   RETURN jsonb_build_object('status','already','customerId',previous);
  END IF;
 END IF;
 IF COALESCE((payload->>'identityLink')::boolean,false) THEN
  IF payload->>'numberHash' IS NOT NULL THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  SELECT * INTO c FROM rain_tree.customers WHERE id=(payload->>'customerId')::uuid AND team_id=(payload->>'teamId')::uuid AND status='active' FOR UPDATE;
  IF NOT FOUND OR c.version<>(payload->>'expectedVersion')::integer THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  IF EXISTS(SELECT 1 FROM rain_tree.dedup_saved WHERE report_id=(payload->>'reportId')::uuid AND number_hash=payload->>'receiptHash')THEN RETURN jsonb_build_object('status','already');END IF;
  UPDATE rain_tree.customers SET profile_enc=payload->>'profileEnc',version=version+1 WHERE id=c.id;
  INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,c.team_id,actor,'customer:manual-identity-link',c.id,payload->>'auditEnc',(payload->>'requestId')::uuid);
  INSERT INTO rain_tree.dedup_saved(report_id,number_hash,customer_id,outcome)VALUES((payload->>'reportId')::uuid,payload->>'receiptHash',c.id,'matched');
  result:=jsonb_build_object('status','saved','customerId',c.id);
 ELSE
  result:=rain_tree.manual_archive(payload);
 END IF;
 IF result->>'status'='saved' AND payload->>'sourceReceipt' IS NOT NULL THEN
  INSERT INTO rain_tree.manual_source_receipts(task_id,source_hash,customer_id)VALUES((payload->>'taskId')::uuid,payload->>'sourceReceipt',(result->>'customerId')::uuid)ON CONFLICT DO NOTHING;
 END IF;
 RETURN result;
END $body$;
REVOKE ALL ON FUNCTION rain_tree.manual_archive_guarded(jsonb) FROM PUBLIC;
