-- Reminders and audited original-file reads only. No lifecycle deletion is enabled.
CREATE FUNCTION rain_tree.file_retention(payload jsonb)RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE actor uuid;team uuid:=(payload->>'teamId')::uuid;member_role text;records jsonb;file_row rain_tree.upload_files%ROWTYPE;anchor timestamptz:=COALESCE((payload->>'beforeTime')::timestamptz,clock_timestamp());due_count integer;overdue_count integer;
BEGIN
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
 IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED');END IF;
 SELECT role INTO member_role FROM rain_tree.memberships WHERE team_id=team AND user_id=actor AND status='active' FOR SHARE;
 IF member_role IS NULL THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED');END IF;
 IF payload->>'mode'='list' THEN
  IF member_role NOT IN('creator','admin')THEN RETURN jsonb_build_object('error','ADMIN_REQUIRED');END IF;
  SELECT count(*)FILTER(WHERE t.created_at+interval '12 months'<=now()+interval '30 days'),count(*)FILTER(WHERE t.created_at+interval '12 months'<=now())INTO due_count,overdue_count FROM rain_tree.upload_files f JOIN rain_tree.upload_tasks t ON t.id=f.task_id AND t.team_id=f.team_id WHERE f.team_id=team AND t.created_at<=anchor;
  SELECT COALESCE(jsonb_agg(to_jsonb(v)),'[]')INTO records FROM(SELECT f.id,f.task_id,f.name_enc,f.size,f.chunk_count,(SELECT count(*)FROM jsonb_object_keys(f.manifest)) AS uploaded_chunks,t.created_at,t.created_at+interval '12 months' AS retain_until
   FROM rain_tree.upload_files f JOIN rain_tree.upload_tasks t ON t.id=f.task_id AND t.team_id=f.team_id WHERE f.team_id=team AND t.created_at<=anchor AND(COALESCE((payload->>'all')::boolean,false)OR t.created_at+interval '12 months'<=now()+interval '30 days')ORDER BY t.created_at,f.id LIMIT 51 OFFSET(payload->>'offset')::integer)v;
  RETURN jsonb_build_object('records',records,'dueCount',due_count,'overdueCount',overdue_count,'snapshotTime',anchor);
 END IF;
 IF payload->>'mode' IN('file','audit')THEN
  SELECT * INTO file_row FROM rain_tree.upload_files WHERE team_id=team AND task_id=(payload->>'taskId')::uuid AND id=(payload->>'fileId')::uuid FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','UPLOAD_NOT_FOUND');END IF;
  IF payload->>'mode'='audit' THEN
   INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,'file:download',file_row.id,payload->>'auditEnc',(payload->>'requestId')::uuid);
   RETURN jsonb_build_object('authorized',true);
  END IF;
  RETURN jsonb_build_object('file',to_jsonb(file_row));
 END IF;
 RETURN jsonb_build_object('error','INVALID_TARGET');
END $body$;
REVOKE ALL ON FUNCTION rain_tree.file_retention(jsonb)FROM PUBLIC;
