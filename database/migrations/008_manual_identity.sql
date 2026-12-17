CREATE TABLE rain_tree.manual_source_receipts (
 task_id uuid NOT NULL REFERENCES rain_tree.upload_tasks(id), source_hash text NOT NULL,
 customer_id uuid NOT NULL REFERENCES rain_tree.customers(id), PRIMARY KEY(task_id,source_hash)
);
REVOKE ALL ON rain_tree.manual_source_receipts FROM PUBLIC;
CREATE FUNCTION rain_tree.manual_archive_guarded(payload jsonb) RETURNS jsonb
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
   IF NOT EXISTS(SELECT 1 FROM rain_tree.customers WHERE id=previous AND team_id=(payload->>'teamId')::uuid AND status='active') THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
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
