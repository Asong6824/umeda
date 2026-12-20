package expo.modules.updates

import android.content.Context
import expo.modules.updates.db.entity.UpdateEntity
import expo.modules.updates.db.enums.UpdateStatus
import java.io.File
import java.util.Date
import java.util.UUID

fun main(args: Array<String>) {
  val root = File(args[0])
  val context = Context(File(root, "journal-cases"))
  UpdatesController.instance.context = context
  fun config(channel: String = "release") = UpdatesConfiguration(context, null, false,
    UpdatesConfigurationOverride(null, UmedaOtaJournal.headers(channel)))
  fun update(sequence: Int, channel: String = "release", embedded: Boolean = false): UpdateEntity = UpdateEntity(
    UUID.fromString("00000000-0000-4000-8000-" + sequence.toString().padStart(12, '0')),
    UpdatesConfiguration.fixtureRuntime, config().scopeKey,
    if (embedded) UpdateStatus.EMBEDDED else UpdateStatus.READY,
    config().updateUrl, UmedaOtaJournal.headers(if (embedded) "release" else channel), Date(sequence.toLong())
  )
  fun selected(vararg updates: UpdateEntity) = UmedaOtaJournal.select(updates.toList(), config())?.update
  fun fetch(update: UpdateEntity, channel: String): String {
    val token = UmedaOtaJournal.begin(channel)
    UmedaOtaJournal.downloaded(update, config(channel))
    return token
  }
  val embedded = update(1, embedded = true)
  val release = update(2)
  val beta = update(3, "beta")
  val canary = update(4, "canary")
  val unrelated = update(5)
  var binary = embedded
  fun reboot() {
    UmedaOtaJournal.prepare(context)
    UmedaOtaJournal.observeEmbedded(binary)
  }
  UmedaOtaJournal.validateHeaders(null)
  check(runCatching { UmedaOtaJournal.validateHeaders(mapOf("x-cindy-update-channel" to "beta")) }.isFailure)

  context.preferences.strings["updatesConfigOverride"] = "legacy malformed override"
  reboot()
  check(!context.preferences.strings.containsKey("updatesConfigOverride"))
  check(selected(embedded, unrelated) === embedded)
  UmedaOtaJournal.confirmed(embedded)
  UmedaOtaJournal.finish(fetch(release, "release"))
  UmedaOtaJournal.selected(release)
  UmedaOtaJournal.confirmed(release)
  check(UmedaOtaJournal.pinned(release.id) && !UmedaOtaJournal.pinned(unrelated.id))

  UmedaOtaJournal.begin("beta")
  reboot()
  check(selected(embedded, release, beta) === release)
  check(UmedaOtaJournal.currentHeaders() == UmedaOtaJournal.headers("release"))
  fetch(beta, "beta")
  reboot()
  check(selected(embedded, release, beta) === beta)
  check(UmedaOtaJournal.pinned(release.id) && UmedaOtaJournal.pinned(beta.id))
  UmedaOtaJournal.selected(beta)
  UmedaOtaJournal.finish(fetch(beta, "beta"))
  reboot()
  check(selected(embedded, release, beta) === beta)
  UmedaOtaJournal.selected(beta)
  reboot()
  check(selected(embedded, release, beta) === release)
  check(!UmedaOtaJournal.pinned(beta.id))

  UmedaOtaJournal.finish(fetch(canary, "canary"))
  UmedaOtaJournal.selected(canary)
  check(UmedaOtaJournal.failed(canary))
  check(selected(embedded, release, canary) === release)
  check(UpdatesController.instance.lastHeaders == UmedaOtaJournal.headers("release"))
  val nextBeta = update(6, "beta")
  UmedaOtaJournal.finish(fetch(nextBeta, "beta"))
  UmedaOtaJournal.selected(nextBeta)
  UmedaOtaJournal.confirmed(nextBeta)
  check(!UmedaOtaJournal.failed(nextBeta))
  reboot()
  check(selected(embedded, release, nextBeta) === nextBeta)
  check(!UmedaOtaJournal.pinned(release.id))
  UmedaOtaJournal.rolledBackToEmbedded()
  check(selected(embedded, nextBeta) === embedded)

  // Expo reuses the DB download identity when an identical ID moves channels.
  val promoted = update(8, "beta")
  val promoteToken = UmedaOtaJournal.begin("release")
  UmedaOtaJournal.downloaded(promoted, config("release"))
  UmedaOtaJournal.finish(promoteToken)
  check(selected(embedded, promoted) === promoted)
  UmedaOtaJournal.confirmed(promoted)
  val olderBinary = update(7, embedded = true)
  binary = olderBinary
  reboot()
  check(selected(embedded, olderBinary, promoted) === promoted)
  val equalBinary = update(9, embedded = true).copy(commitTime = promoted.commitTime)
  binary = equalBinary
  reboot()
  check(selected(equalBinary, promoted) === promoted)
  val newerBinary = update(10, embedded = true)
  binary = newerBinary
  reboot()
  check(selected(embedded, newerBinary, promoted) === newerBinary)
  check(!UmedaOtaJournal.pinned(promoted.id))
  UmedaOtaJournal.confirmed(newerBinary)
  // A deliberately requested older channel after installation is not pruned on
  // every boot; only an actual change to the binary identity triggers pruning.
  val explicitOlder = update(6, "release")
  UmedaOtaJournal.finish(fetch(explicitOlder, "release"))
  reboot()
  check(selected(newerBinary, explicitOlder) === explicitOlder)
  UmedaOtaJournal.confirmed(explicitOlder)
  val newerPending = update(12, "beta")
  UmedaOtaJournal.finish(fetch(newerPending, "beta"))
  val nextBinary = update(11, embedded = true)
  binary = nextBinary
  reboot()
  check(selected(nextBinary, newerPending) === newerPending)
  check(UmedaOtaJournal.failed(newerPending))
  check(selected(newerBinary, nextBinary, newerPending) === nextBinary)

  UpdatesConfiguration.fixtureRuntime = "r2"
  val embedded2 = update(7, embedded = true)
  binary = embedded2
  reboot()
  check(selected(embedded2, release) === embedded2)
  check(!UmedaOtaJournal.pinned(nextBeta.id))
  val notDirectory = File(root, "not-a-directory").apply { writeText("fixture") }
  val unavailable = Context(notDirectory)
  unavailable.preferences.writable = false
  UmedaOtaJournal.prepare(unavailable)
  UmedaOtaJournal.observeEmbedded(embedded2)
  check(UmedaOtaJournal.capabilities()["available"] == false)
  check(selected(embedded2, update(15)) === embedded2)
  check(runCatching { UmedaOtaJournal.begin("release") }.isFailure)
  println("PASS: Android journal migration, kill windows, pending retry, same-process rollback, pinning, runtime and I/O cases")
}
