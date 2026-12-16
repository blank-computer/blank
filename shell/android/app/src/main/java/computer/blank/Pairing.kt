package computer.blank

import android.content.Context
import android.content.Intent
import android.net.Uri

/**
 * The one thing this app keeps: the page's address and the secret, in its
 * private storage. Unpairing is Android's own "Clear storage" for the app.
 */
object Pairing {
  data class Link(val page: String, val secret: String) {
    /** The server's origin, where `/ws` and the files are. */
    val origin: String get() = Uri.parse(page).let { "${it.scheme}://${it.encodedAuthority}" }
  }

  private fun prefs(context: Context) = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)

  /** A pairing link is the page's own address with the secret in its fragment: `https://host[:port]/#<secret>`. */
  fun parse(text: String): Link? {
    val uri = Uri.parse(text.trim())
    if (uri.scheme != "https" && uri.scheme != "http") return null
    val secret = uri.encodedFragment?.takeIf { it.isNotBlank() } ?: return null
    if (uri.host.isNullOrEmpty()) return null
    val page = uri.buildUpon().fragment(null).build().toString().ifEmpty { return null }
    return Link(if (uri.path.isNullOrEmpty()) "$page/" else page, secret)
  }

  /** `blank://pair?link=<url-encoded pairing link>`, from a tap anywhere. */
  fun fromIntent(intent: Intent?): Link? {
    val data = intent?.data ?: return null
    if (data.scheme != "blank" || data.host != "pair") return null
    return data.getQueryParameter("link")?.let(::parse)
  }

  fun load(context: Context): Link? {
    val p = prefs(context)
    val page = p.getString("page", null) ?: return null
    val secret = p.getString("secret", null) ?: return null
    return Link(page, secret)
  }

  /** Pairing again starts the notifications afresh: nothing older than this moment is announced. */
  fun save(context: Context, link: Link) {
    prefs(context).edit().putString("page", link.page).putString("secret", link.secret).apply()
    context.getSharedPreferences("announced", Context.MODE_PRIVATE).edit().clear().apply()
  }
}
