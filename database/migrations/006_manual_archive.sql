CREATE FUNCTION rain_tree.manual_archive(payload jsonb)RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE actor uuid;team uuid:=(payload->>'teamId')::uuid;r record;c record;target uuid:=(payload->>'customerId')::uuid;receipt text:=payload->>'receiptHash';
BEGIN
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
 IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED');END IF;
 PERFORM 1 FROM rain_tree.teams WHERE id=team FOR SHARE;
 PERFORM 1 FROM rain_tree.memberships WHERE team_id=team AND user_id=actor AND status='active' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED');END IF;
 SELECT x.* INTO r FROM rain_tree.dedup_reports x JOIN rain_tree.dedup_active a ON a.report_id=x.id JOIN rain_tree.upload_tasks t ON t.id=x.task_id WHERE x.id=(payload->>'reportId')::uuid AND x.task_id=(payload->>'taskId')::uuid AND x.team_id=team AND x.status='ready' AND x.source_version=t.version FOR UPDATE OF x FOR SHARE OF t;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
 IF EXISTS(SELECT 1 FROM rain_tree.dedup_saved WHERE report_id=r.id AND number_hash=receipt)THEN RETURN jsonb_build_object('status','already');END IF;
 IF payload->>'expectedCustomerId' IS NOT NULL THEN
  SELECT * INTO c FROM rain_tree.customers WHERE id=target AND team_id=team AND status='active' FOR UPDATE;
  IF NOT FOUND OR c.version<>(payload->>'expectedVersion')::integer THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  IF NOT EXISTS(SELECT 1 FROM rain_tree.documents WHERE team_id=team AND customer_id=target AND status='valid' AND number_hmac=payload->>'numberHash')THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  UPDATE rain_tree.customers SET profile_enc=payload->>'profileEnc',version=version+1 WHERE id=target;
 ELSE
  IF payload->>'numberHash' IS NOT NULL AND EXISTS(SELECT 1 FROM rain_tree.documents WHERE team_id=team AND number_hmac=payload->>'numberHash' AND status='valid')THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  INSERT INTO rain_tree.customers(id,team_id,profile_enc,created_by)VALUES(target,team,payload->>'profileEnc',actor);
  IF payload->>'numberHash' IS NOT NULL THEN
   INSERT INTO rain_tree.documents(id,team_id,customer_id,type_code,number_enc,number_hmac,is_primary)VALUES((payload->>'documentId')::uuid,team,target,payload->>'typeCode',payload->>'numberEnc',payload->>'numberHash',true);
  END IF;
 END IF;
 INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,'customer:roster-manual-save',target,payload->>'auditEnc',(payload->>'requestId')::uuid);
 INSERT INTO rain_tree.dedup_saved(report_id,number_hash,customer_id,outcome)VALUES(r.id,receipt,target,CASE WHEN payload->>'expectedCustomerId' IS NULL THEN 'created' ELSE 'matched' END);
 RETURN jsonb_build_object('status','saved','customerId',target);
EXCEPTION WHEN unique_violation THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');
END $body$;
REVOKE ALL ON FUNCTION rain_tree.manual_archive(jsonb)FROM PUBLIC;
