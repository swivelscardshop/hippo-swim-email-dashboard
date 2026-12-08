# Hippo Swim Email Dashboard

A local dashboard for monitoring several Gmail accounts from one Windows computer. A Google app password connects each Gmail account without a Google Cloud project.

## Start the dashboard on Windows

1. Install [Node.js 22 LTS or newer](https://nodejs.org/en/download), then open a new terminal.
2. Right-click the dashboard ZIP, choose **Extract All**, and open the extracted **hippo-email** folder. Open Terminal in the folder containing `package.json`.
3. In PowerShell, run:

   ```powershell
   npm.cmd ci
   npm.cmd start
   ```

4. Leave PowerShell running. Open [http://localhost:3000](http://localhost:3000). **Try Sample Inbox** lets you try the interface with fictional mail.

On later runs, open that same folder and run `npm.cmd start`. Press **Ctrl+C** to stop the app.

## Connect directly to Gmail without Google Cloud

1. Sign in to the Gmail account you want to connect. In [Google Account Security](https://myaccount.google.com/security), enable **2-Step Verification**.
2. Open [Google App Passwords](https://myaccount.google.com/apppasswords). Create an app password named **Hippo Swim Dashboard** and copy the 16-character password that Google generates.
3. In the dashboard, click **Connect Gmail**. Enter the Gmail address and that app password. Use the generated app password for this step and keep your regular Google password for Google sign-in.
4. Repeat the steps for each mailbox. Each address needs its own app password. Start with your personal Gmail. Google can hide app passwords for some work or school accounts, Advanced Protection accounts, or accounts configured with security keys only.

Use **All accounts** for the latest 15 matching emails per mailbox, or select one mailbox for more pages. The number beside a mailbox is its unread inbox count. The first page updates about once a minute while the dashboard is visible. Use **Refresh** to check immediately.

The Read column reflects Gmail’s current read flag. It cannot say who opened a message or when. Viewing a message in this dashboard leaves that flag alone. **Linked reply** means a later sent message references the original. **Later sent in thread** is an estimate. **Marked answered** comes from the mailbox’s answered flag. If the Sent folder is unavailable in IMAP, we show **Reply status unavailable** unless Gmail supplied an answered flag.

Direct connections monitor Gmail in read-only mode. If you already set up Google OAuth, the **Connect with Google** option is still available when those credentials are configured. OAuth-connected accounts can also send, reply, change read status, and archive from the dashboard.

## Sign in to the hosted dashboard with Google

The Render login redirects to Google's own sign-in page. Choose the Gmail or Google Workspace account configured as the dashboard owner. The sign-in asks Google for your account identity and email address. Gmail mailbox access is a separate consent step.

### Update a dashboard already deployed on Render

1. Copy the existing HTTPS Render URL. Open [Google Cloud Console](https://console.cloud.google.com/) and select or create your project. In **Google Auth Platform**, configure the consent screen. For a personal Gmail on an External app in Testing, add the owner account under **Audience → Test users**.
2. In **Google Auth Platform → Clients**, create or reuse a **Web application** OAuth client. Add the following exact authorized redirect URI, replacing the domain with your deployed domain:

   ```text
   https://YOUR-SERVICE.onrender.com/login/callback
   ```

   For **Connect with Google** inside the dashboard, enable the **Gmail API**, add the Gmail modify permission under **Data Access**, add each mailbox to **Test users** if your app is in Testing, and register the additional redirect URI `https://YOUR-SERVICE.onrender.com/oauth/callback`. Skip that mailbox setup if you only need to sign in and view accounts already connected.
3. In your Render web service's **Environment**, set these values before deploying this update:

   | Variable | Value |
   | --- | --- |
   | `DASHBOARD_GOOGLE_EMAIL` | The exact Gmail or Workspace address that will be allowed to sign in |
   | `GOOGLE_CLIENT_ID` | The Web application Client ID |
   | `GOOGLE_CLIENT_SECRET` | The Web application Client Secret |

   Keep the existing `APP_STORAGE_SECRET` and disk mount. They preserve access to your connected mailboxes. The old `DASHBOARD_PASSWORD` is unused by this version and can be removed after the update.
4. Replace the app files in your private repository with the contents of the updated ZIP's `hippo-email` folder. Commit and push the change to the branch connected to Render. Wait for a successful redeploy, open the Render URL, and click **Sign in with Google**.

### New Render deployment

1. Push the contents of `hippo-email` to the root of a private GitHub repository. Sign in to [Render](https://dashboard.render.com/) and choose **New → Blueprint** and that repository.
2. Provide the three Google values listed above. The Blueprint creates the web service and a 1 GB disk mounted at `/var/data` and generates `APP_STORAGE_SECRET`.
3. After Render assigns the URL, finish registering its exact `/login/callback` in Google before testing sign-in. Register `/oauth/callback` as well if you will connect mailboxes with Google. If you later add a custom domain, set `APP_ORIGIN` to that exact HTTPS origin and register both redirect URLs for the new domain.

The hosted dashboard authorizes one Google account to view its connected mailboxes. A browser session lasts up to eight hours or until the service restarts. Never commit your Google client secret or the account-storage files to the repository.

Render documentation [Deploy a Blueprint](https://render.com/docs/infrastructure-as-code) · [Persistent disks](https://render.com/docs/disks).

## Troubleshooting

| What you see | What to check |
| --- | --- |
| App Passwords is missing | Check that 2-Step Verification is on. If this is a work or school account, ask the administrator whether app passwords and IMAP access are available. |
| Google rejected the direct connection | Copy the app password Google generated for that exact account. Changing your Google account password revokes app passwords. |
| Google reports `redirect_uri_mismatch` | The OAuth client must be a **Web application**. Hosted login uses your exact HTTPS domain plus `/login/callback`. Connecting mailboxes uses the domain plus `/oauth/callback`. |
| Google blocks access or returns `access_denied` | Check **Audience → Test users** and use the Google account listed there. A Workspace administrator may restrict third-party OAuth. |
| Gmail requests a reconnect after several days | External apps in Google's Testing status typically get refresh tokens that expire after seven days with Gmail permissions. Reconnect the account to resume testing. |
| An account from the old read-only version opens email but can't change it | If you copied its `accounts.json` into the new folder, it is migrated to encrypted storage. Reconnect the account using the same OAuth client and grant the new permission. |
| Port 3000 is already in use | Stop the other local dashboard or process using that port before starting this copy. |

For local use, app passwords and OAuth tokens are stored in encrypted `accounts.enc`, with their key in `accounts.key`. Render stores the encrypted accounts file on its persistent disk and uses the storage secret from its environment. Keep both kinds of keys and `.env` private. **Manage accounts → Disconnect** removes that dashboard's saved access. To revoke a direct connection at Google, remove the password under [App Passwords](https://myaccount.google.com/apppasswords). For OAuth, remove the app under [Google Account connections](https://myaccount.google.com/connections). Local and hosted deployments use a single-operator dashboard. Its optional OAuth permission is a [restricted Google scope](https://developers.google.com/workspace/gmail/api/auth/scopes). For a shared or public rollout, plan host access controls and check Google's verification requirements first.

## Optional Google OAuth setup

1. Sign in at [Google Cloud Console](https://console.cloud.google.com/). Select the Google Cloud project you already created for Hippo Swim, or create one called **Hippo Swim Email Dashboard**.
2. In that project, go to **APIs & Services → Library**, search for **Gmail API**, open it, and click **Enable**.
3. Open **Google Auth Platform**. If it shows **Get started**, enter an app name and your own email for the user support and developer contact fields. For personal Gmail or accounts outside your Workspace organization, choose **External**.
4. Under **Audience**, keep the publishing status on **Testing** for your initial test. In **Test users**, add the exact address of your personal Gmail. Add each Hippo Swim Gmail address here before connecting it later.
5. Under **Data Access**, add the Gmail scope `https://www.googleapis.com/auth/gmail.modify`. Look for it under Gmail API, or paste the URL under the option to manually add scopes.
6. Under **Clients**, click **Create client** and choose **Web application**. Under **Authorized redirect URIs**, click **Add URI** and paste this exact value:

   ```text
   http://localhost:3000/oauth/callback
   ```

   If your project already has a Web application client with this exact redirect, reuse it. Copy the **Client ID** and **Client Secret** when Google shows them. If you already have the downloaded Google credentials JSON, these are the `client_id` and `client_secret` values in its `web` section. Keep the secret on your computer.

After creating the OAuth credentials, copy `.env.example` to `.env` in the app folder. Fill in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` and restart. Open **Manage Accounts** and choose **Connect with Google**.

Official documentation [App passwords](https://support.google.com/accounts/answer/185833) · [Google OAuth setup](https://developers.google.com/workspace/guides/configure-oauth-consent) · [Web application credentials](https://developers.google.com/workspace/guides/create-credentials) · [Token expiration](https://developers.google.com/identity/protocols/oauth2#expiration).
