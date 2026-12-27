# YouTube Live

This module allows you to control YouTube live events/broadcasts.

Every action and feedback works upon a specified broadcast. The broadcast is
specified either by selecting it from a dropdown populated with recent
broadcasts that the action might be performed upon, or by specifying its ID (the
part after the `?v=...` in a YouTube video URL) as textual input. A checkbox
switches between the two modes.

Broadcasts can be created in YouTube Studio, or from Companion using the
[create/bind actions](#creating-and-starting-a-broadcast-without-youtube-studio)
below.

## Available actions

- **Start broadcast test** - This action initializes the broadcast. You'll need
  to explicitly use this only if you want to launch the so-called "monitor
  stream" of a broadcast. The same goal can be achieved by visiting the Live
  Control Room of the broadcast when stream video data is being sent to YouTube.
- **Go live** - This action starts the broadcast, making it viewable by the
  broadcast's audience.
- **Finish broadcast** - This action ends an active YouTube broadcast.
- **Advance broadcast to next phase** - This action transitions a broadcast to
  its next phase, whatever it might be: off → testing → live → finished.
- **Refresh broadcast/stream feedbacks** - This action refreshes the broadcast
  lifecycle status/stream health and their feedbacks/variables. This can
  typically be useful for quickly checking if your RTMP stream data has
  successfully reached the corresponding YouTube endpoint.
- **Reload everything from YouTube** - This action forces all cached data to be
  reloaded from YouTube. Use this action to make broadcasts created after
  Companion startup appear in the Companion UI.
- **Send message to live chat** - This action sends a message (200 chars max.)
  to a YouTube broadcast's live chat.
- **Insert advertisement (cuepoint)** - This action inserts an advertisement in
  the YouTube broadcast.
- **Set visibility** - This action sets the visibility (publicly viewable and
  listed in your YouTube channel, publicly viewable but unlisted in your
  channel, privately viewable only by specific people) of the specified
  broadcast.
- **Set title** - This action sets the title of the specified broadcast.
- **Set description** - This action sets the description of the specified
  broadcast.
- **Prepend text to description** - This action inserts the given text at
  beginning of the description.
- **Append text to description** - This action inserts the given text at end of
  the description.
- **Add chapter timecode to description** - This action inserts a chapter
  timecode at the end of the description.

- **Create stream** - Creates a live stream (the ingest endpoint your encoder
  sends to) and sets the variables `last_stream_id`, `last_stream_key` and
  `last_ingest_url`.
- **Get stream details (key and ingest URL)** - Looks up an existing stream, by
  ID or exact title, and sets the same variables. Use this with a reusable
  stream whose key is already configured in your encoder.
- **Create broadcast** - Creates a broadcast and sets `last_broadcast_id`.
  Every option of YouTube's `liveBroadcasts.insert` that matters here is
  configurable. Defaults: private, go live automatically when data arrives, end
  automatically when the stream stops, monitor stream off, scheduled to start a
  few seconds from now. Latency, DVR and embedding can't be changed once the
  broadcast is live.
- **Bind broadcast to stream** - Binds a broadcast to a stream.
- **Wait for stream to receive data** - Waits until YouTube is receiving video
  on a stream, and fails after a timeout.
- **Delete broadcast** / **Delete stream** - Permanently delete. Both require
  ticking a confirmation checkbox. A broadcast that is testing or live is never
  deleted.

[ytapi]: https://developers.google.com/youtube/v3/live/docs/liveBroadcasts/transition

## Creating and starting a broadcast without YouTube Studio

With a reusable stream whose key is already set in your encoder, a typical
button does, in order:

1. **Create broadcast** (leave "Go live automatically" ticked).
2. **Bind broadcast to stream** - broadcast: text mode with
   `$(<connection label>:last_broadcast_id)`; stream ID: the ID of your reusable
   stream (see **Get stream details**).
3. Start your encoder.
4. **Wait for stream to receive data**.

With "Go live automatically" ticked and the monitor stream off, the broadcast goes
live by itself once YouTube receives data. Otherwise add a **Go live** action
after step 4.

To create a new stream each time instead, replace the reusable stream with
**Create stream** before the bind, and pass `$(<connection label>:last_stream_key)`
and `$(<connection label>:last_ingest_url)` to your encoder.

**The stream key is a credential.** Anyone who can read the variable can stream to
your channel. It is never written to the Companion log by this module.

### Variables

| Variable | Contents |
| --- | --- |
| `last_result` | `running`, `ok` or `error`, for the last create/get/bind/delete/wait action |
| `last_error` | Message of the last failed action (empty otherwise) |
| `last_error_action` | Which action failed |
| `last_broadcast_id` | ID of the most recently created broadcast |
| `last_stream_id` | ID of the most recently created or fetched stream |
| `last_stream_key` | Its stream key |
| `last_ingest_url` | Its ingest URL |

Each broadcast also has `broadcast_<id>_stream_status` (`active`, `inactive`, ...).

### Feedbacks

- **Stream bound to broadcast is receiving data** - boolean; can be used as a
  trigger condition.
- **Last create/get/bind/delete/wait action failed** - boolean; can be used to
  color a button, or in a trigger to react to a failure (for example, stop your
  encoder).

### Errors and cleanup

- A failing action sets `last_result` to `error`, fills `last_error` (including
  YouTube's error reason, such as `quotaExceeded`) and fails the Companion action.
  Authentication failures also show on the connection status.
- Creating things is never retried, because a retry could create duplicates.
  **Get stream details** and **Bind broadcast to stream** can retry on rate
  limiting and temporary network/server errors (default: 2 retries).
- Nothing is cleaned up automatically. If a bind fails after the broadcast was
  created, use **Delete broadcast** (or fix the problem and bind again).

### API quota

YouTube gives each Google Cloud project 10,000 quota units per day. Creating,
binding, deleting and transitioning each cost 50 units; reads cost 1. A start with
a new stream costs about 150-200 units. The periodic status refresh costs 2 units
per refresh interval.

## Configuration

To use Companion to manipulate the YouTube broadcasts in a YouTube channel,
you'll need to perform some Google/YouTube setup.

### Create a Google Cloud project

First, create a Google Cloud project (or select an existing one) to host a
Google Cloud application that Companion can manipulate to perform actions.

1. Open the [Google Cloud Console](https://console.cloud.google.com/home/dashboard)
   and select "Create a Project".
   - Name it whatever you want -- the name won't appear anywhere visible to
     anyone using Companion.
2. Select the project once you've created it, using the "Select" UI that appears
   for it.
3. Under "Getting Started" on the project dashboard, select "Explore and enable
   APIs", then click "Enable APIs and services".
4. Find the "YouTube Data API v3" API, click on it, then click "Enable" in the
   API's overview page.

### Create an application

Next create a Google Cloud application in the project to manipulate YouTube
channel broadcasts.

1. Go to [https://console.cloud.google.com/apis/credentials](https://console.cloud.google.com/apis/credentials).
2. Click the "Configure consent screen" button, then click "Get started".
3. Under "App Information":
   - Enter a name for the application that will be displayed when you grant
     consent to the application to manipulate your YouTube channel.
   - Enter an email address for "support" for the application, that will be
     displayed during the consent process. (This should probably be your own
     email address.)
4. Under "Audience":
   - Select "External". (This audience will be narrowed to specific test users
     shortly.)
   - (Unfortunately, if you're using a Google account in a Google Workspace, the
     "Internal" audience type won't work to manipulate a YouTube brand account
     within that Workspace -- only to manipulate non-brand YouTube channels.
     This is a [known](https://issuetracker.google.com/issues/218885162)
     [issue](https://issuetracker.google.com/issues/188719921): the recommended
     workaround is to set it to "External" audience and add specific test users,
     i.e. to do what this document recommends.)
5. Under "Contact Information", use your own email address.

Then give the application the power to edit YouTube broadcast data:

1. Go to [https://console.cloud.google.com/auth/scopes](https://console.cloud.google.com/auth/scopes).
2. Click "Add or remove scopes".
3. Add `https://www.googleapis.com/auth/youtube.force-ssl` as a scope.
4. Click "Save" at bottom of the page.

### Create application credentials and enter them in Companion

Create application credentials (a client ID and a client secret) that can be
used to connect to the application.

1. Within your project, click on "Clients", then the "+ Create client" button.
2. Select the "Web application" application type.
3. Give the client whatever name you want, for example "YouTube Companion app".
   (This only appears in the Google Cloud interface.)
4. In the "Authorized redirect URIs" section, specify a URL on `localhost` that
   includes a port number that isn't in use.
   - For example, if loading [`http://localhost:3000`](http://localhost:3000)
     displays a "Site not found" page when you click it, you could enter
     `http://localhost:3000`.
   - Or if `3000` loads, instead try some other random number: `9362` or
     `28667`, say. (It can be pretty much any positive number smaller than
     `65536`, but avoid using numbers smaller than `1000`.)
5. Copy/paste the URL you set as an authorized redirect URI into the Companion
   **OAuth redirect URL** setting _exactly as written_.
   - _Don't accidentally add a trailing slash or whitespace!_
6. Click "Create".

A dialog will display, showing the created client ID and a client secret. (The
client secret will be inaccessible once you close the dialog, so if you lose it,
you'll have to create new credentials.) The created client ID and client secret
should look something like this:

|                   | **Value**                                                                  |
| ----------------- | -------------------------------------------------------------------------- |
| **Client ID**     | `123456789012-abcdef1ghij2klmno34pqr56stu7vwxy.apps.googleusercontent.com` |
| **Client secret** | `ABCDEF-GH1iJkl2mnoPQrsTuvwx3YZABcdE`                                      |

Copy/paste these into Companion connection settings, then save settings.

### Set the audience for your application

Next, allow your Google account to access the application by adding your account
(and any others you want to have access) as a permitted user of it, if
necessary. (An "Internal" user type will not require this, but it may require
other steps be taken to register users for access that are beyond the scope of
this document. And if you have the resources to get an "External" app fully
reviewed, you probably shouldn't be relying on these instructions!)

1. Go to [https://console.cloud.google.com/auth/audience](https://console.cloud.google.com/auth/audience).
2. With an "External" user type in "Testing" status, you must manually add your
   Google account as a user.
   - Scroll down to the "Test users" section, and add the email address of the
     Google account you want to use to access your YouTube channel.
   - **Note:** Each time you give consent for YouTube to allow Companion to
     manipulate your YouTube broadcasts, you'll have to ignore a warning about
     the app being in testing.

### Give consent to YouTube to perform YouTube operations as requested by Companion

Finally, open the YouTube consent screen for your Google Cloud application by
clicking the link in connection settings. (The full consent link is also logged
in the connection log after you click the link in settings.) Instructions for
completing the consent process can be found underneath that link.

Consent while in "Testing" status only lasts a week. After that you'll have to
reopen the consent screen and recomplete the consent process.

## Action configuration

When creating actions to operate upon a broadcast, pick the broadcast to work
with from the dropdown menu. The dropdown will contain all previously created
broadcasts that the action might be performed on _eventually_: for example, the
action to start a broadcast will list unstarted broadcasts while omitting those
already started, while the action to send a message to live chat will list
unstarted and live broadcasts but will omit completed broadcasts.

Alternatively, if you have the YouTube broadcast ID, you can check the checkbox
to switch to a text input and enter it there. The text field supports
variables, so you can also store the broadcast ID in a variable and change that
variable as needed.

## Thanks

Big thanks to members of [AVC Silicon Hill](https://avc.sh.cvut.cz/) for
inspiration for further development.
