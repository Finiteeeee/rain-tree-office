-- Real customer-trip membership; removed rows remain historical, never deleted.
ALTER TABLE rain_tree.trips ADD COLUMN roster_version integer NOT NULL DEFAULT 1;
CREATE TABLE rain_tree.trip_participants (
 team_id uuid NOT NULL,trip_id uuid NOT NULL,customer_id uuid NOT NULL,
 status text NOT NULL CHECK(status IN('active','removed')),source_task_id uuid NOT NULL REFERENCES rain_tree.upload_tasks(id),
 joined_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),removed_at timestamptz,
 PRIMARY KEY(team_id,trip_id,customer_id),
 FOREIGN KEY(team_id,trip_id) REFERENCES rain_tree.trips(team_id,id),
 FOREIGN KEY(team_id,customer_id) REFERENCES rain_tree.customers(team_id,id)
);
CREATE INDEX ON rain_tree.trip_participants(team_id,customer_id);
CREATE TABLE rain_tree.trip_sources (
 team_id uuid NOT NULL,trip_id uuid NOT NULL,task_id uuid NOT NULL REFERENCES rain_tree.upload_tasks(id),report_id uuid NOT NULL REFERENCES rain_tree.dedup_reports(id),
 PRIMARY KEY(team_id,trip_id,task_id),FOREIGN KEY(team_id,trip_id) REFERENCES rain_tree.trips(team_id,id)
);
REVOKE ALL ON rain_tree.trip_participants,rain_tree.trip_sources FROM PUBLIC;
CREATE FUNCTION rain_tree.delivery(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,rain_tree AS $body$
DECLARE team uuid:=(payload->>'teamId')::uuid;actor uuid;tr record;rep record;result jsonb;ids jsonb;before_ids jsonb;task uuid:=(payload->>'taskId')::uuid;cid uuid:=(payload->>'customerId')::uuid;
BEGIN
 SELECT user_id INTO actor FROM rain_tree.sessions WHERE token_hash=payload->>'tokenHash' AND revoked_at IS NULL AND expires_at>now() FOR SHARE;
 IF actor IS NULL THEN RETURN jsonb_build_object('error','SESSION_EXPIRED');END IF;
 PERFORM 1 FROM rain_tree.memberships WHERE user_id=actor AND team_id=team AND status='active' FOR SHARE;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','TEAM_ACCESS_DENIED');END IF;
 IF payload->>'mode' IN('preview','link','roster') THEN
  SELECT * INTO tr FROM rain_tree.trips WHERE team_id=team AND id=(payload->>'tripId')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','TRIP_NOT_FOUND');END IF;
 END IF;
 IF payload->>'mode' IN('preview','link') THEN
  -- Serialize with report/source edits and archive receipts; never accept client customer IDs.
  PERFORM 1 FROM rain_tree.upload_tasks WHERE team_id=team AND id=task FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','UPLOAD_NOT_FOUND');END IF;
  SELECT r.* INTO rep FROM rain_tree.dedup_active a JOIN rain_tree.dedup_reports r ON r.id=a.report_id JOIN rain_tree.upload_tasks u ON u.id=r.task_id
   WHERE a.task_id=task AND r.team_id=team AND r.status='ready' AND r.source_version=u.version;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  IF rep.id::text<>payload->>'reportId' THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  SELECT COALESCE(jsonb_agg(id ORDER BY id),'[]') INTO ids FROM(SELECT DISTINCT c.id FROM rain_tree.dedup_saved s JOIN rain_tree.customers c ON c.id=s.customer_id AND c.team_id=team AND c.status='active' WHERE s.report_id=rep.id)c;
  IF payload ? 'sourceCustomerIds' THEN
   IF EXISTS(SELECT 1 FROM jsonb_array_elements_text(payload->'sourceCustomerIds')v WHERE NOT(ids ? v))THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
   SELECT COALESCE(jsonb_agg(v ORDER BY v),'[]') INTO ids FROM(SELECT DISTINCT value AS v FROM jsonb_array_elements_text(payload->'sourceCustomerIds'))s;
  END IF;
  SELECT COALESCE(jsonb_agg(customer_id ORDER BY customer_id),'[]') INTO before_ids FROM rain_tree.trip_participants WHERE team_id=team AND trip_id=tr.id AND status='active';
  IF payload->>'mode'='preview' THEN RETURN jsonb_build_object('customerIds',ids,'beforeIds',before_ids,'version',tr.roster_version);END IF;
  IF tr.roster_version<>(payload->>'expectedVersion')::integer OR ids<>payload->'customerIds' THEN RETURN jsonb_build_object('error','VERSION_CONFLICT');END IF;
  IF jsonb_array_length(ids)=0 OR jsonb_array_length(ids)>5000 THEN RETURN jsonb_build_object('error','INVALID_TARGET');END IF;
  IF payload->>'strategy' NOT IN('append','replace') THEN RETURN jsonb_build_object('error','INVALID_TARGET');END IF;
  INSERT INTO rain_tree.trip_participants(team_id,trip_id,customer_id,status,source_task_id)
   SELECT team,tr.id,value::uuid,'active',task FROM jsonb_array_elements_text(ids)
   ON CONFLICT(team_id,trip_id,customer_id)DO UPDATE SET status='active',removed_at=NULL,updated_at=now();
  IF payload->>'strategy'='replace' THEN
   UPDATE rain_tree.trip_participants SET status='removed',removed_at=now(),updated_at=now() WHERE team_id=team AND trip_id=tr.id AND status='active' AND NOT(customer_id::text IN(SELECT jsonb_array_elements_text(ids)));
  END IF;
  UPDATE rain_tree.trips SET roster_version=roster_version+1 WHERE id=tr.id;
  INSERT INTO rain_tree.trip_sources VALUES(team,tr.id,task,rep.id)ON CONFLICT(team_id,trip_id,task_id)DO UPDATE SET report_id=rep.id;
  INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id) VALUES((payload->>'auditId')::uuid,team,actor,'updateTripRoster',tr.id,payload->>'auditEnc',(payload->>'requestId')::uuid);
  RETURN jsonb_build_object('version',tr.roster_version+1,'linked',jsonb_array_length(ids));
 ELSIF payload->>'mode' IN('roster','customers') THEN
  SELECT COALESCE(jsonb_agg(to_jsonb(c)),'[]') INTO result FROM(
   SELECT c.id,c.profile_enc,
    (SELECT count(*) FROM rain_tree.trip_participants p WHERE p.team_id=team AND p.customer_id=c.id AND p.status='active')AS trip_count,
    (SELECT COALESCE(jsonb_agg(to_jsonb(d)ORDER BY d.type_code,d.is_primary DESC,d.id),'[]') FROM(SELECT id,type_code,number_enc,is_primary FROM rain_tree.documents WHERE team_id=team AND customer_id=c.id AND status='valid')d)AS documents
   FROM rain_tree.customers c WHERE c.team_id=team AND c.status='active' AND(payload->>'mode'='customers' OR EXISTS(SELECT 1 FROM rain_tree.trip_participants p WHERE p.team_id=team AND p.trip_id=tr.id AND p.customer_id=c.id AND p.status='active'))
   ORDER BY c.id LIMIT(CASE WHEN payload->>'mode'='customers' OR payload->>'full'='true' THEN 10001 ELSE 51 END) OFFSET COALESCE((payload->>'offset')::integer,0))c;
  IF payload->>'mode'='roster' THEN RETURN jsonb_build_object('trip',to_jsonb(tr),'records',result,'total',(SELECT count(*)FROM rain_tree.trip_participants p JOIN rain_tree.customers c ON c.id=p.customer_id AND c.team_id=team AND c.status='active' WHERE p.team_id=team AND p.trip_id=tr.id AND p.status='active'));END IF;
  RETURN jsonb_build_object('records',result);
 ELSIF payload->>'mode'='history' THEN
  PERFORM 1 FROM rain_tree.customers WHERE id=cid AND team_id=team;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','CUSTOMER_NOT_FOUND');END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(h)),'[]') INTO result FROM(
   SELECT t.id,t.name,t.departure_date,p.status,p.joined_at,p.removed_at,p.updated_at,p.source_task_id
   FROM rain_tree.trip_participants p JOIN rain_tree.trips t ON t.id=p.trip_id AND t.team_id=team
   WHERE p.team_id=team AND p.customer_id=cid ORDER BY t.departure_date DESC,t.id LIMIT(CASE WHEN payload->>'full'='true' THEN 10001 ELSE 51 END) OFFSET COALESCE((payload->>'offset')::integer,0))h;
  RETURN jsonb_build_object('history',result,'total',(SELECT count(*)FROM rain_tree.trip_participants WHERE team_id=team AND customer_id=cid),'tripCount',(SELECT count(*)FROM rain_tree.trip_participants WHERE team_id=team AND customer_id=cid AND status='active'));
 ELSIF payload->>'mode'='audit' THEN
  INSERT INTO rain_tree.audit_events(id,team_id,actor_id,action,target_id,detail_enc,request_id)VALUES((payload->>'auditId')::uuid,team,actor,'exportOrViewRoster',(payload->>'targetId')::uuid,payload->>'auditEnc',(payload->>'requestId')::uuid);
  RETURN jsonb_build_object('recorded',true);
 END IF;
 RETURN jsonb_build_object('error','INVALID_TARGET');
END $body$;
REVOKE ALL ON FUNCTION rain_tree.delivery(jsonb)FROM PUBLIC;
