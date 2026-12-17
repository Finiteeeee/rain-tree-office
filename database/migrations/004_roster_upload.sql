CREATE TABLE rain_tree.upload_tasks(
 id uuid PRIMARY KEY,team_id uuid NOT NULL REFERENCES rain_tree.teams(id),created_by uuid NOT NULL REFERENCES rain_tree.users(id),
 creation_key text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 version integer NOT NULL DEFAULT 1,status text NOT NULL DEFAULT 'draft' CHECK(status IN('draft','confirmed')),
 config_enc text,UNIQUE(team_id,created_by,creation_key),UNIQUE(team_id,id)
);
CREATE TABLE rain_tree.upload_files(
 id uuid PRIMARY KEY,team_id uuid NOT NULL,task_id uuid NOT NULL,name_enc text NOT NULL,size integer NOT NULL CHECK(size>0 AND size<=20971520),
 chunk_count integer NOT NULL CHECK(chunk_count>0 AND chunk_count<=40),manifest jsonb NOT NULL DEFAULT '{}',
 parsed_enc text,summary_enc text,FOREIGN KEY(team_id,task_id) REFERENCES rain_tree.upload_tasks(team_id,id),UNIQUE(task_id,id)
);
CREATE INDEX ON rain_tree.upload_tasks(team_id,created_at DESC,id);
CREATE TABLE rain_tree.upload_sheet_trips(task_id uuid NOT NULL REFERENCES rain_tree.upload_tasks(id),file_id uuid NOT NULL REFERENCES rain_tree.upload_files(id),sheet_id text NOT NULL,trip_id uuid NOT NULL REFERENCES rain_tree.trips(id),PRIMARY KEY(task_id,file_id,sheet_id));
REVOKE ALL ON rain_tree.upload_sheet_trips FROM PUBLIC;
REVOKE ALL ON rain_tree.upload_tasks,rain_tree.upload_files FROM PUBLIC;
CREATE FUNCTION rain_tree.roster_dispatch(operation text,payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE actor uuid;team uuid:=(payload->>'teamId')::uuid;task_record record;file_record record;item jsonb;result jsonb;trip_id uuid;
BEGIN
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
 IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED'); END IF;
 PERFORM 1 FROM rain_tree.memberships WHERE team_id=team AND user_id=actor AND status='active' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED'); END IF;
 IF operation='listUploads' THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]') INTO result FROM (SELECT id,status,version,created_at,updated_at FROM rain_tree.upload_tasks WHERE team_id=team ORDER BY created_at DESC,id DESC LIMIT 51 OFFSET (payload->>'offset')::integer)t;
  RETURN jsonb_build_object('tasks',result);
 END IF;
 IF operation='createUpload' THEN
  INSERT INTO rain_tree.upload_tasks(id,team_id,created_by,creation_key)VALUES((payload->>'id')::uuid,team,actor,payload->>'creationKey') ON CONFLICT(team_id,created_by,creation_key) DO NOTHING;
  SELECT * INTO task_record FROM rain_tree.upload_tasks WHERE team_id=team AND created_by=actor AND creation_key=payload->>'creationKey' FOR UPDATE;
  IF task_record.id<>(payload->>'id')::uuid THEN RETURN jsonb_build_object('id',task_record.id,'reused',true); END IF;
  FOR item IN SELECT * FROM jsonb_array_elements(payload->'files') LOOP
   INSERT INTO rain_tree.upload_files(id,team_id,task_id,name_enc,size,chunk_count) VALUES((item->>'id')::uuid,team,task_record.id,item->>'nameEnc',(item->>'size')::integer,(item->>'chunkCount')::integer);
  END LOOP;
  INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,'roster:upload-start',task_record.id,payload->>'auditEnc',(payload->>'requestId')::uuid);
  RETURN jsonb_build_object('id',task_record.id,'reused',false);
 END IF;
 SELECT * INTO task_record FROM rain_tree.upload_tasks WHERE team_id=team AND id=(payload->>'taskId')::uuid FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','UPLOAD_NOT_FOUND'); END IF;
 IF operation='getUpload' THEN
  IF payload->>'auditId' IS NOT NULL THEN
   INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,'roster:task-view',task_record.id,payload->>'auditEnc',(payload->>'requestId')::uuid);
  END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY id),'[]') INTO result FROM rain_tree.upload_files f WHERE task_id=task_record.id;
  RETURN jsonb_build_object('task',to_jsonb(task_record),'files',result,'tripLinks',(SELECT COALESCE(jsonb_agg(to_jsonb(l)),'[]') FROM rain_tree.upload_sheet_trips l WHERE task_id=task_record.id));
 END IF;
 IF task_record.status='confirmed' THEN RETURN jsonb_build_object('error','UPLOAD_CONFIRMED'); END IF;
 IF operation IN('saveUploadChunk','saveUploadParse') THEN
  SELECT * INTO file_record FROM rain_tree.upload_files WHERE team_id=team AND task_id=task_record.id AND id=(payload->>'fileId')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','UPLOAD_NOT_FOUND'); END IF;
  IF operation='saveUploadChunk' THEN
   IF file_record.parsed_enc IS NOT NULL THEN RETURN jsonb_build_object('saved',true); END IF;
   IF (payload->>'index')::integer<0 OR (payload->>'index')::integer>=file_record.chunk_count THEN RETURN jsonb_build_object('error','INVALID_CHUNK'); END IF;
   IF file_record.manifest ? (payload->>'index') AND file_record.manifest->>(payload->>'index')<>payload->>'digest' THEN RETURN jsonb_build_object('error','CHUNK_CONFLICT'); END IF;
   UPDATE rain_tree.upload_files SET manifest=jsonb_set(manifest,ARRAY[payload->>'index'],to_jsonb(payload->>'digest')) WHERE id=file_record.id;
  ELSE
   IF file_record.parsed_enc IS NOT NULL THEN RETURN jsonb_build_object('saved',true); END IF;
   IF (SELECT count(*) FROM jsonb_object_keys(file_record.manifest))<>file_record.chunk_count THEN RETURN jsonb_build_object('error','UPLOAD_INCOMPLETE'); END IF;
   UPDATE rain_tree.upload_files SET parsed_enc=payload->>'parsedEnc',summary_enc=payload->>'summaryEnc' WHERE id=file_record.id;
  END IF;
 ELSE
  IF task_record.version<>(payload->>'expectedVersion')::integer THEN RETURN jsonb_build_object('error','VERSION_CONFLICT'); END IF;
  IF operation='confirmUpload' THEN
   IF EXISTS(SELECT 1 FROM rain_tree.upload_files WHERE task_id=task_record.id AND parsed_enc IS NULL) THEN RETURN jsonb_build_object('error','UPLOAD_INCOMPLETE'); END IF;
   FOR item IN SELECT * FROM jsonb_array_elements(payload->'trips') LOOP
    INSERT INTO rain_tree.trips(id,team_id,name,normalized_name,departure_date)VALUES((item->>'id')::uuid,team,item->>'name',item->>'normalizedName',(item->>'departureDate')::date)ON CONFLICT(team_id,normalized_name,departure_date)DO NOTHING;
    SELECT id INTO trip_id FROM rain_tree.trips WHERE team_id=team AND normalized_name=item->>'normalizedName' AND departure_date=(item->>'departureDate')::date;
    INSERT INTO rain_tree.upload_sheet_trips(task_id,file_id,sheet_id,trip_id)VALUES(task_record.id,(item->>'fileId')::uuid,item->>'sheetId',trip_id);
   END LOOP;
   UPDATE rain_tree.upload_tasks SET status='confirmed' WHERE id=task_record.id;
  ELSIF operation<>'saveUploadConfig' THEN RAISE EXCEPTION 'Unsupported roster operation'; END IF;
  UPDATE rain_tree.upload_tasks SET config_enc=payload->>'configEnc' WHERE id=task_record.id;
  INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,CASE WHEN operation='confirmUpload' THEN 'roster:confirm' ELSE 'roster:mapping' END,task_record.id,payload->>'auditEnc',(payload->>'requestId')::uuid);
 END IF;
 UPDATE rain_tree.upload_tasks SET version=version+1,updated_at=now() WHERE id=task_record.id;
 RETURN jsonb_build_object('saved',true);
END $body$;
REVOKE ALL ON FUNCTION rain_tree.roster_dispatch(text,jsonb) FROM PUBLIC;
