CREATE FUNCTION rain_tree.customer_management(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE actor uuid;team uuid:=(payload->>'teamId')::uuid;cid uuid:=(payload->>'customerId')::uuid;c rain_tree.customers%ROWTYPE;d rain_tree.documents%ROWTYPE;result jsonb;
BEGIN
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
 IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED');END IF;
 PERFORM 1 FROM rain_tree.memberships WHERE team_id=team AND user_id=actor AND status='active' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED');END IF;
 IF payload->>'mode'='logs' THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(e)),'[]') INTO result FROM(SELECT a.id,a.actor_id,m.display_name,a.action,a.target_id,a.detail_enc,a.created_at FROM rain_tree.audit_events a LEFT JOIN rain_tree.memberships m ON m.team_id=team AND m.user_id=a.actor_id WHERE a.team_id=team AND a.created_at<=COALESCE((payload->>'beforeTime')::timestamptz,now()) ORDER BY a.created_at DESC,a.id DESC LIMIT 51 OFFSET(payload->>'offset')::integer)e;
  RETURN jsonb_build_object('records',result,'snapshotTime',COALESCE((payload->>'beforeTime')::timestamptz,now()));
 END IF;
 IF payload->>'mode'='logRead' THEN
  INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,'audit:view',team,payload->>'auditEnc',(payload->>'requestId')::uuid);
  RETURN jsonb_build_object('recorded',true);
 END IF;
 SELECT * INTO c FROM rain_tree.customers WHERE team_id=team AND id=cid AND status='active' FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','CUSTOMER_NOT_FOUND');END IF;
 IF c.version<>(payload->>'expectedVersion')::integer THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
 IF payload->>'mode'='profile' THEN
  UPDATE rain_tree.customers SET profile_enc=payload->>'profileEnc',version=version+1 WHERE id=cid;
 ELSIF payload->>'mode'='addDocument' THEN
  IF EXISTS(SELECT 1 FROM rain_tree.documents WHERE team_id=team AND type_code=payload->>'typeCode' AND number_hmac=payload->>'numberHash' AND status='valid') THEN RETURN jsonb_build_object('error','DOCUMENT_EXISTS');END IF;
  IF(payload->>'isPrimary')::boolean THEN UPDATE rain_tree.documents SET is_primary=false WHERE team_id=team AND customer_id=cid AND type_code=payload->>'typeCode' AND status='valid';END IF;
  INSERT INTO rain_tree.documents(id,team_id,customer_id,type_code,number_enc,number_hmac,is_primary)VALUES((payload->>'documentId')::uuid,team,cid,payload->>'typeCode',payload->>'numberEnc',payload->>'numberHash',(payload->>'isPrimary')::boolean);
  UPDATE rain_tree.customers SET version=version+1 WHERE id=cid;
 ELSIF payload->>'mode' IN('primary','invalidate') THEN
  SELECT * INTO d FROM rain_tree.documents WHERE team_id=team AND customer_id=cid AND id=(payload->>'documentId')::uuid AND status='valid' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','INVALID_TARGET');END IF;
  IF payload->>'mode'='primary' THEN
   UPDATE rain_tree.documents SET is_primary=false WHERE team_id=team AND customer_id=cid AND type_code=d.type_code AND status='valid';
   UPDATE rain_tree.documents SET is_primary=true WHERE id=d.id;
  ELSE UPDATE rain_tree.documents SET status='invalid',is_primary=false WHERE id=d.id;END IF;
  UPDATE rain_tree.customers SET version=version+1 WHERE id=cid;
 ELSE RETURN jsonb_build_object('error','INVALID_TARGET');END IF;
 INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,'customer:'||(payload->>'mode'),cid,payload->>'auditEnc',(payload->>'requestId')::uuid);
 RETURN jsonb_build_object('id',cid,'version',c.version+1);
EXCEPTION WHEN unique_violation THEN RETURN jsonb_build_object('error','DOCUMENT_EXISTS');
END $body$;
REVOKE ALL ON FUNCTION rain_tree.customer_management(jsonb)FROM PUBLIC;
