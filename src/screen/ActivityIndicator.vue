<!-- The adjacent text names the operation, including when motion is reduced. -->
<template>
  <span class="activity-indicator" aria-hidden="true" />
</template>

<style scoped>
.activity-indicator {
  display: inline-block;
  box-sizing: border-box;
  width: 1em;
  height: 1em;
  flex: none;
  margin-inline-end: 0.45em;
  vertical-align: -0.125em;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: turn 0.8s linear infinite;
}
@keyframes turn {
  to {
    transform: rotate(1turn);
  }
}
@media (prefers-reduced-motion: reduce) {
  .activity-indicator {
    animation: none;
  }
}
</style>
