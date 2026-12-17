ALTER TABLE rain_tree.upload_files ADD COLUMN source_index integer;
ALTER TABLE rain_tree.upload_files ADD COLUMN source_digest text;
CREATE TABLE rain_tree.dedup_reports(
 id uuid PRIMARY KEY,team_id uuid NOT NULL REFERENCES rain_tree.teams(id),task_id uuid NOT NULL REFERENCES rain_tree.upload_tasks(id),
 created_by uuid NOT NULL REFERENCES rain_tree.users(id),created_at timestamptz NOT NULL DEFAULT now(),source_version integer NOT NULL,
 status text NOT NULL DEFAULT 'building' CHECK(status IN('building','ready')),reference_enc text NOT NULL,labels_enc text NOT NULL,config_enc text NOT NULL,
 summary jsonb NOT NULL,index_expected integer NOT NULL CHECK(index_expected BETWEEN 0 AND 5000)
);
CREATE TABLE rain_tree.dedup_active(task_id uuid PRIMARY KEY REFERENCES rain_tree.upload_tasks(id),report_id uuid NOT NULL REFERENCES rain_tree.dedup_reports(id));
CREATE TABLE rain_tree.dedup_history(
 report_id uuid NOT NULL REFERENCES rain_tree.dedup_reports(id),team_id uuid NOT NULL,task_id uuid NOT NULL,row_key text NOT NULL,
 number_hash text NOT NULL,file_id uuid NOT NULL,sheet_id text NOT NULL,row_number integer NOT NULL,name_enc text NOT NULL,
 PRIMARY KEY(report_id,row_key)
);
CREATE INDEX ON rain_tree.dedup_history(team_id,number_hash,task_id);
CREATE TABLE rain_tree.dedup_saved(report_id uuid NOT NULL REFERENCES rain_tree.dedup_reports(id),number_hash text NOT NULL,customer_id uuid NOT NULL REFERENCES rain_tree.customers(id),outcome text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(report_id,number_hash));
REVOKE ALL ON rain_tree.dedup_saved FROM PUBLIC;
REVOKE ALL ON rain_tree.dedup_reports,rain_tree.dedup_active,rain_tree.dedup_history FROM PUBLIC;
CREATE FUNCTION rain_tree.dedup_dispatch(operation text,payload jsonb)RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE actor uuid;team uuid:=(payload->>'teamId')::uuid;task_record record;report_record record;item jsonb;result jsonb;customers jsonb;history jsonb;reports jsonb;customer_record record;target_customer uuid;outcome text;entry_hash text;
BEGIN
 IF operation='createUploadWithSources' THEN
  PERFORM 1 FROM rain_tree.teams WHERE id=team FOR SHARE;
  result:=rain_tree.roster_dispatch('createUpload',payload);
  IF result ? 'error' OR (result->>'reused')::boolean THEN RETURN result; END IF;
  FOR item IN SELECT * FROM jsonb_array_elements(payload->'files') LOOP
   UPDATE rain_tree.upload_files SET source_index=(item->>'sourceIndex')::integer,source_digest=item->>'sourceDigest' WHERE id=(item->>'id')::uuid AND task_id=(result->>'id')::uuid;
  END LOOP;
  RETURN result;
 END IF;
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
 IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED'); END IF;
 PERFORM 1 FROM rain_tree.teams WHERE id=team FOR SHARE;
 PERFORM 1 FROM rain_tree.memberships WHERE team_id=team AND user_id=actor AND status='active' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED'); END IF;
 SELECT * INTO task_record FROM rain_tree.upload_tasks WHERE id=(payload->>'taskId')::uuid AND team_id=team FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','UPLOAD_NOT_FOUND'); END IF;
 IF operation='dedupLookup' THEN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('customerId',c.id,'profileEnc',c.profile_enc,'version',c.version,'numberHash',d.number_hmac)),'[]') INTO customers
   FROM rain_tree.documents d JOIN rain_tree.customers c ON c.id=d.customer_id AND c.team_id=d.team_id
   WHERE d.team_id=team AND d.status='valid' AND c.status='active' AND d.number_hmac IN(SELECT jsonb_array_elements_text(payload->'hashes'))
   AND ((payload->>'includeTaskCustomers')::boolean IS TRUE OR NOT EXISTS(SELECT 1 FROM rain_tree.dedup_saved s JOIN rain_tree.dedup_reports r ON r.id=s.report_id WHERE r.task_id=task_record.id AND s.customer_id=c.id AND s.outcome='created'));
  SELECT COALESCE(jsonb_agg(to_jsonb(h)-'rn'),'[]') INTO history FROM (
   SELECT h.*,row_number()OVER(PARTITION BY h.number_hash ORDER BY r.created_at DESC,h.row_key)rn,count(*)OVER(PARTITION BY h.number_hash)total
   FROM rain_tree.dedup_history h JOIN rain_tree.dedup_active a ON a.report_id=h.report_id JOIN rain_tree.dedup_reports r ON r.id=h.report_id AND r.status='ready'
   WHERE h.team_id=team AND h.task_id<>task_record.id AND h.number_hash IN(SELECT jsonb_array_elements_text(payload->'hashes'))
  )h WHERE rn<=10;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.id,'taskId',r.task_id,'labelsEnc',r.labels_enc,'createdAt',r.created_at)),'[]') INTO reports
   FROM rain_tree.dedup_reports r WHERE id IN(SELECT DISTINCT (h->>'report_id')::uuid FROM jsonb_array_elements(history)h);
  RETURN jsonb_build_object('customers',customers,'history',history,'reports',reports);
 END IF;
 IF operation='dedupGet' THEN
  SELECT r.* INTO report_record FROM rain_tree.dedup_reports r JOIN rain_tree.dedup_active a ON a.report_id=r.id WHERE a.task_id=task_record.id AND r.team_id=team AND r.status='ready';
  IF NOT FOUND THEN RETURN jsonb_build_object('error','REPORT_NOT_FOUND'); END IF;
  INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,'roster:report-view',report_record.id,payload->>'auditEnc',(payload->>'requestId')::uuid);
  RETURN to_jsonb(report_record)||jsonb_build_object('stale',report_record.source_version<>task_record.version,'saveState',(SELECT jsonb_build_object('customers',count(DISTINCT s.customer_id),'created',count(DISTINCT s.customer_id)FILTER(WHERE s.outcome='created'),'matched',count(DISTINCT s.customer_id)FILTER(WHERE s.outcome IN('matched','updated')))FROM rain_tree.dedup_saved s WHERE s.report_id=report_record.id));
 END IF;
 IF operation='dedupArchive' THEN
  SELECT r.* INTO report_record FROM rain_tree.dedup_reports r JOIN rain_tree.dedup_active a ON a.report_id=r.id WHERE a.task_id=task_record.id AND r.id=(payload->>'reportId')::uuid AND r.status='ready' FOR UPDATE OF r;
  IF NOT FOUND OR report_record.source_version<>task_record.version THEN RETURN jsonb_build_object('error','VERSION_CONFLICT'); END IF;
  result:='[]'::jsonb;
  FOR item IN SELECT * FROM jsonb_array_elements(payload->'entries') LOOP
   BEGIN
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(item->'hashes')h WHERE NOT EXISTS(SELECT 1 FROM rain_tree.dedup_saved s WHERE s.report_id=report_record.id AND s.number_hash=h))THEN
     result:=result||jsonb_build_array(jsonb_build_object('status','already','customerId',item->>'customerId'));CONTINUE;
    END IF;
    target_customer:=(item->>'customerId')::uuid;
    IF item->>'expectedCustomerId' IS NOT NULL THEN
     SELECT * INTO customer_record FROM rain_tree.customers c WHERE c.id=target_customer AND c.team_id=team AND c.status='active' FOR UPDATE;
     IF NOT FOUND OR customer_record.version<>(item->>'expectedVersion')::integer THEN result:=result||jsonb_build_array(jsonb_build_object('status','conflict','customerId',target_customer));CONTINUE;END IF;
     IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(item->'hashes')h WHERE NOT EXISTS(SELECT 1 FROM rain_tree.documents d WHERE d.team_id=team AND d.customer_id=target_customer AND d.number_hmac=h AND d.status='valid'))THEN result:=result||jsonb_build_array(jsonb_build_object('status','conflict','customerId',target_customer));CONTINUE;END IF;
     IF (item->>'update')::boolean THEN UPDATE rain_tree.customers SET profile_enc=item->>'profileEnc',version=version+1 WHERE id=target_customer;outcome:='updated';ELSE outcome:='matched';END IF;
    ELSE
     IF EXISTS(SELECT 1 FROM rain_tree.documents d WHERE d.team_id=team AND d.status='valid' AND d.number_hmac=item->>'numberHash')THEN result:=result||jsonb_build_array(jsonb_build_object('status','conflict','customerId',target_customer));CONTINUE;END IF;
     INSERT INTO rain_tree.customers(id,team_id,profile_enc,created_by)VALUES(target_customer,team,item->>'profileEnc',actor);
     INSERT INTO rain_tree.documents(id,team_id,customer_id,type_code,number_enc,number_hmac,is_primary)VALUES((item->>'documentId')::uuid,team,target_customer,item->>'typeCode',item->>'numberEnc',item->>'numberHash',true);
     outcome:='created';
    END IF;
    INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((item->>'auditId')::uuid,team,actor,'customer:roster-save',target_customer,item->>'auditEnc',(payload->>'requestId')::uuid);
    FOR entry_hash IN SELECT jsonb_array_elements_text(item->'hashes') LOOP INSERT INTO rain_tree.dedup_saved(report_id,number_hash,customer_id,outcome)VALUES(report_record.id,entry_hash,target_customer,outcome)ON CONFLICT DO NOTHING;END LOOP;
    result:=result||jsonb_build_array(jsonb_build_object('status',outcome,'customerId',target_customer));
   EXCEPTION WHEN unique_violation THEN result:=result||jsonb_build_array(jsonb_build_object('status','conflict','customerId',target_customer));
   END;
  END LOOP;
  RETURN jsonb_build_object('results',result);
 END IF;
 IF task_record.version<>(payload->>'expectedVersion')::integer THEN RETURN jsonb_build_object('error','VERSION_CONFLICT'); END IF;
 IF EXISTS(SELECT 1 FROM rain_tree.upload_files WHERE task_id=task_record.id AND parsed_enc IS NULL)THEN RETURN jsonb_build_object('error','UPLOAD_INCOMPLETE');END IF;
 IF operation='dedupBegin' THEN
  INSERT INTO rain_tree.dedup_reports(id,team_id,task_id,created_by,source_version,reference_enc,labels_enc,config_enc,summary,index_expected)
   VALUES((payload->>'reportId')::uuid,team,task_record.id,actor,task_record.version,payload->>'referenceEnc',payload->>'labelsEnc',payload->>'configEnc',payload->'summary',(payload->>'indexExpected')::integer);
  RETURN jsonb_build_object('saved',true);
 END IF;
 SELECT * INTO report_record FROM rain_tree.dedup_reports WHERE id=(payload->>'reportId')::uuid AND task_id=task_record.id AND team_id=team FOR UPDATE;
 IF NOT FOUND OR report_record.status<>'building' THEN RETURN jsonb_build_object('error','REPORT_NOT_FOUND'); END IF;
 IF operation='dedupStage' THEN
  FOR item IN SELECT * FROM jsonb_array_elements(payload->'rows') LOOP
   INSERT INTO rain_tree.dedup_history(report_id,team_id,task_id,row_key,number_hash,file_id,sheet_id,row_number,name_enc)
   VALUES(report_record.id,team,task_record.id,item->>'rowKey',item->>'numberHash',(item->>'fileId')::uuid,item->>'sheetId',(item->>'rowNumber')::integer,item->>'nameEnc')ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN jsonb_build_object('saved',true);
 END IF;
 IF operation<>'dedupFinish' THEN RAISE EXCEPTION 'Unsupported dedup operation';END IF;
 IF(SELECT count(*)FROM rain_tree.dedup_history WHERE report_id=report_record.id)<>report_record.index_expected THEN RETURN jsonb_build_object('error','REPORT_INCOMPLETE');END IF;
 UPDATE rain_tree.dedup_reports SET status='ready' WHERE id=report_record.id;
 INSERT INTO rain_tree.dedup_active(task_id,report_id)VALUES(task_record.id,report_record.id)ON CONFLICT(task_id)DO UPDATE SET report_id=EXCLUDED.report_id;
 INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,'roster:dedup',report_record.id,payload->>'auditEnc',(payload->>'requestId')::uuid);
 RETURN jsonb_build_object('saved',true);
END $body$;
REVOKE ALL ON FUNCTION rain_tree.dedup_dispatch(text,jsonb)FROM PUBLIC;
