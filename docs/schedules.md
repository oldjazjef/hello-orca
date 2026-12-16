# Schedules (recurring jobs)

A schedule is a task that hello-orca starts by itself at fixed times, e.g. "every night at 03:00 check the dependencies
and open a pull request" or "Fridays at 17:00 tidy up the board". Each run is a normal job: it gets a thread in the main
chat, appears in the jobs flow (with a "Scheduled" tag) and in the Runs sidebar, and goes through the usual change set,
approval and auto-merge.

Schedules live under **Settings → Schedules**. All members see them; owners and admins create, change, switch on and
off, start ("Run now") and delete them. Above the jobs flow a strip shows the switched-on schedules with their next run
and the state of the last run; the Runs sidebar lists them under "Scheduled" across all projects.

## When

| Repeat | Stored as |
| --- | --- |
| Daily, weekdays (Mon–Fri), weekly, monthly, hourly | cron expression, e.g. `0 3 * * *`, `30 7 * * 1-5` |
| Every N minutes or hours | interval (`minutes`) |
| Cron expression | five fields as in crontab (`minute hour day month weekday`) |

Cron times apply in the schedule's **time zone** (IANA name, default: the browser's), including daylight saving time.
Intervals keep their rhythm from the last planned run. A new schedule starts at its next time, not immediately. The editor
shows the next three runs as a preview.

## Safe defaults (configurable per schedule)

| Setting | Default | Options |
| --- | --- | --- |
| Overlap: previous run still queued or running | Skip the run | Start it afterwards (several missed runs become one), start in parallel |
| Missed times (server offline for more than 5 minutes) | Catch up once | Skip and wait for the next time |
| Pause after failures in a row | 3 | 0 = never; the count starts again when the schedule is switched on or changed |

A failed run that the Coordinator retries successfully does not count as a failure (the newest attempt of a job counts).
If the target agent or team is deleted, the schedule pauses itself. Both pauses post a note in the main chat.

Limits for every project: at most 25 schedules, runs at least 5 minutes apart (cron and interval).

## Coordinator

With **"The coordinator may create, change and delete schedules"** switched on (off by default), the Coordinator gets
the tools `save_schedule` and `delete_schedule` and sees the schedules (with their IDs) in its project state. You can then
ask in the chat for recurring work. Every change it makes appears as a note in the main chat. Switched off, the tools
answer with an error and the Coordinator points to the settings.

## Technical notes

- Table `project_schedules`; jobs carry `schedule_id`. The scheduler (`ScheduleRunner`) checks every 30 seconds;
  `for update skip locked` and the planned time make sure that with several server replicas exactly one starts a run.
- API: `GET/POST …/projects/:id/schedules`, `PUT/DELETE …/schedules/:scheduleId`, `POST …/schedules/:scheduleId/run`,
  `PUT …/projects/:id/schedule-settings`, `GET /api/workspaces/:id/sidebar-schedules`. Live updates via the stream event
  `schedulesChanged`.
- The Coordinator tools need an updated host (runner MCP). Everything else only needs the server.
